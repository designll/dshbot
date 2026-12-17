/** Telegram private-chat Source for the Superagent Router and Ticket workers. */
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { key, latestReport, threadKey, type OutboundMessage, type Trigger } from '../core/index.ts'
import { checkedImText, IM_WORDS, wordCount } from '../infra/text.ts'
import { KV } from '../kv.ts'
import { health, sourceContext, type SourceContext } from './host.ts'
import type { SourceKind } from './kind.ts'

export const SOURCE = 'telegram'
const TOKEN_ENV = 'DBOT_TELEGRAM_TOKEN'
const ConfigSchema = z.object({
  chatIds: z.array(z.object({ id: z.string().regex(/^-?\d+$/) }).strict()).default([]),
  pollSeconds: z.number().int().min(1).max(30).default(20),
}).strict()
export type TelegramConfig = z.infer<typeof ConfigSchema>
const accepts = (config: TelegramConfig, chatId: string): boolean => config.chatIds.some(chat => chat.id === chatId)

const MessageSchema = z.object({
  message_id: z.number().int(), date: z.number().int(), text: z.string().optional(),
  chat: z.object({ id: z.number().int(), type: z.string() }),
  from: z.object({ id: z.number().int(), is_bot: z.boolean().optional() }).optional(),
  reply_to_message: z.object({ message_id: z.number().int(), text: z.string().optional() }).optional(),
}).passthrough()
const UpdateSchema = z.object({ update_id: z.number().int(), message: MessageSchema.optional() }).passthrough()
type TelegramMessage = z.infer<typeof MessageSchema>
type TelegramUpdate = z.infer<typeof UpdateSchema>

function token(): string {
  const value = process.env[TOKEN_ENV]
  if (!value) throw new Error(`${TOKEN_ENV} is not configured`)
  return value
}

/** Never include the token or Telegram's response body in an exception. */
async function api<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`https://api.telegram.org/bot${token()}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  })
  if (!response.ok) {
    if (response.status === 403) throw new TelegramGone()
    throw new Error(`Telegram ${method} returned HTTP ${response.status}`)
  }
  const payload: unknown = await response.json()
  const result = z.object({ ok: z.literal(true), result: z.unknown() }).safeParse(payload)
  if (!result.success) throw new Error(`Telegram ${method} returned an invalid response`)
  return result.data.result as T
}
/** A Telegram conversation or bot address that the Bot API says can no longer receive messages. */
class TelegramGone extends Error {}

/** Telegram does not offer an idempotency key for sendMessage; retries after an ambiguous timeout may duplicate a reply. */
export async function sendTelegram(_host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const { chatId, messageId } = message.channel.address
  if (!chatId || !messageId) throw new Error('Missing Telegram reply address')
  const prefix = message.ticketId ? `[dbot:${message.ticketId}]\n` : ''
  const text = prefix + checkedImText(message.text)
  if (text.length > 4096) throw new Error('Telegram message exceeds 4096 characters')
  try {
    await api('sendMessage', { chat_id: chatId, text,
      reply_parameters: { message_id: Number(messageId), allow_sending_without_reply: true } })
  } catch (error) {
    if (error instanceof TelegramGone) return 'gone'
    throw error
  }
  return 'sent'
}

export const telegramKind: SourceKind<TelegramConfig> = {
  kind: SOURCE,
  title: { zh: 'Telegram', en: 'Telegram' },
  description: { zh: '在授权私聊中接收任务，按工单回复结果和进度。', en: 'Receives tasks in allowed private chats and replies with ticket results and progress.' },
  schema: ConfigSchema,
  fields: [
    { key: 'chatIds', type: 'rows', label: { zh: '允许的私聊', en: 'Allowed private chats' },
      columns: [{ key: 'id', type: 'text', label: { zh: 'chat_id', en: 'chat_id' }, pattern: '-?[0-9]+' }] },
    { key: 'pollSeconds', type: 'number', min: 1, max: 30, advanced: true, label: { zh: '长轮询秒数', en: 'Long polling seconds' } },
  ],
  health: [SOURCE],
  scope: ({ meta }, config) => accepts(config, String(meta.chatId))
    ? { listened: true, observed: false, row: String(meta.chatId) }
    : { listened: false, reason: 'chat_not_allowed' },
  channel: {
    allowed: (address, config) => accepts(config, address.chatId ?? ''),
    send: sendTelegram,
    link: address => ({ url: '', label: { zh: 'Telegram 私聊', en: 'Telegram private chat' },
      ...(address.messageId ? { triggerId: key(SOURCE, address.chatId ?? '', address.messageId) } : {}) }),
  },
  repliesTo: trigger => typeof trigger.meta.parentId === 'string'
    ? key(SOURCE, String(trigger.meta.chatId ?? ''), trigger.meta.parentId) : undefined,
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().regex(/^\d+$/), name: z.string().max(100).optional() }).strict()).default([]) }).strict(),
    fields: [{ key: 'allowed', type: 'rows', label: { zh: '能发起工作的 Telegram 用户', en: 'Telegram users who may originate work' },
      columns: [{ key: 'id', type: 'text', label: { zh: 'user_id', en: 'user_id' }, pattern: '[0-9]+' },
        { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] }],
    explicit: { zh: '名单内用户在允许的私聊中发送消息。', en: 'An allowed user sends a message in an allowed private chat.' },
    rows: stored => ConfigSchema.parse(stored).chatIds.map(chat => ({ id: chat.id, label: chat.id,
      note: { zh: '私聊', en: 'Private chat' },
      cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: false } })),
  },
  environment: { variables: [{ key: 'DSH_SUPERAGENT_TELEGRAM_CHAT', description: {
    zh: '发起工单的 Telegram chat_id；其他来源的工单为空', en: 'Telegram chat_id that started the Ticket; empty for other Sources' } }],
    values: ({ trigger }) => ({ DSH_SUPERAGENT_TELEGRAM_CHAT: trigger?.source === SOURCE ? String(trigger.meta.chatId) : '' }) },
}

/** Resolve a reply into an existing task by persisted incoming-message map or the ticket marker on a bot reply. */
export function rootMessage(ctx: Pick<SourceContext, 'state' | 'tickets'>, message: TelegramMessage): string {
  const chatId = String(message.chat.id)
  const parent = message.reply_to_message
  if (!parent) return String(message.message_id)
  const marker = /\[dbot:([^\]\n]+)\]/.exec(parent.text ?? '')?.[1]
  const ticket = marker ? ctx.tickets.get(marker) : undefined
  const original = ticket?.channels.find(channel => channel.source === SOURCE && channel.address.chatId === chatId)
  return original?.address.rootMessageId
    ?? ctx.state.get(KV.telegram.thread(chatId, parent.message_id))
    ?? String(parent.message_id)
}

export function telegramTrigger(message: TelegramMessage, root: string): Trigger | undefined {
  if (!message.text?.trim() || !message.from || message.from.is_bot || message.chat.type !== 'private') return
  const chatId = String(message.chat.id)
  const messageId = String(message.message_id)
  const thread = `${chatId}:${root}`
  return { id: key(SOURCE, chatId, messageId), source: SOURCE, threads: [{ source: SOURCE, id: thread }],
    actor: { source: SOURCE, id: String(message.from.id) }, human: true, addressed: 'direct',
    at: new Date(message.date * 1000).toISOString(), text: message.text,
    channel: { source: SOURCE, thread: `telegram:${thread}`, address: { chatId, messageId, rootMessageId: root } },
    meta: { chatId, messageId, rootMessageId: root,
      ...(message.reply_to_message ? { parentId: String(message.reply_to_message.message_id) } : {}) } }
}

function status(ctx: SourceContext, update: TelegramUpdate, message: TelegramMessage): void {
  const chatId = String(message.chat.id)
  const tickets = ctx.tickets.open().filter(ticket => ticket.channels.some(channel => channel.source === SOURCE && channel.address.chatId === chatId))
  const text = tickets.length ? tickets.slice(0, 5).map(ticket => {
    const report = latestReport(ticket)
    return `${ticket.id.slice(0, 8)} ${ticket.title.slice(0, 32)} · ${report?.state ?? 'queued'}`
  }).join('\n') : '没有进行中的工单。'
  ctx.notify({ id: key('telegram-status', String(update.update_id)), kind: 'notice', text,
    channel: { source: SOURCE, thread: `telegram:${chatId}:status`, address: { chatId, messageId: String(message.message_id) } } })
}

export async function pollTelegram(ctx: SourceContext, config: TelegramConfig, signal?: AbortSignal): Promise<number> {
  const offset = ctx.state.get(KV.telegram.offset) ?? 0
  const result = await api<unknown>('getUpdates', { offset, timeout: config.pollSeconds, limit: 100, allowed_updates: ['message'] }, signal)
  const updates = z.array(z.unknown()).parse(result)
  for (const item of updates) {
    if (signal?.aborted) break
    const identity = z.object({ update_id: z.number().int() }).safeParse(item)
    if (!identity.success) continue
    const parsed = UpdateSchema.safeParse(item)
    if (!parsed.success) {
      ctx.state.set(KV.telegram.offset, identity.data.update_id + 1)
      continue
    }
    const update = parsed.data
    const message = update.message
    if (message && message.chat.type === 'private' && accepts(config, String(message.chat.id))) {
      if (message.text?.trim() === '/status') status(ctx, update, message)
      else {
        const root = rootMessage(ctx, message)
        const trigger = telegramTrigger(message, root)
        if (trigger) {
          await ctx.receive(trigger)
          ctx.state.set(KV.telegram.thread(String(message.chat.id), message.message_id), root)
          ctx.threads.describe(threadKey(trigger.threads[0]!), { label: message.text?.slice(0, 60) })
        }
      }
    }
    ctx.state.set(KV.telegram.offset, update.update_id + 1)
  }
  return updates.length
}

/** Publish the latest progress only after the Router or a person has passed that exact report. */
export function publishProgress(ctx: SourceContext, config: TelegramConfig): number {
  let count = 0
  for (const ticket of ctx.tickets.open()) {
    const channel = ticket.channels.find(item => item.source === SOURCE && accepts(config, item.address.chatId ?? ''))
    const report = ticket.assignments.at(-1)?.report
    if (!channel || !report || report.state !== 'progress' || !report.summary.trim()) continue
    const reviewId = ctx.state.get(KV.review.latest(ticket.id))
    const review = reviewId && ctx.state.get(KV.review.case(reviewId))
    if (!review || review.reportAt !== report.at || review.summary !== report.summary
      || review.reportState !== report.state || (review.human?.verdict ?? review.review?.verdict) !== 'pass') continue
    const version = `${report.at}:${report.summary}`
    if (ctx.state.get(KV.telegram.progress(ticket.id)) === version) continue
    const heading = `进度 · ${ticket.title.slice(0, 60)}\n`
    let summary = report.summary.slice(0, 280)
    while (summary && wordCount(heading + summary) > IM_WORDS) summary = summary.slice(0, -20)
    const text = heading + summary
    ctx.atomic(() => {
      ctx.notify({ id: key('telegram-progress', ticket.id, version), kind: 'notice', text, channel, ticketId: ticket.id })
      ctx.state.set(KV.telegram.progress(ticket.id), version)
    })
    count++
  }
  return count
}

async function watch(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  await ctx.ready
  if (!ctx.configured()) { ctx.report(SOURCE, health('paused', 'setupPending')); return }
  let failures = 0
  while (!signal.aborted) {
    const config = ctx.config<TelegramConfig>(SOURCE)
    if (!config || !config.chatIds.length) {
      ctx.report(SOURCE, health('paused', 'sourceOff'))
      await delay(5000, undefined, { signal }).catch(() => {})
      continue
    }
    if (!process.env[TOKEN_ENV]) {
      ctx.report(SOURCE, { state: 'paused', detail: `${TOKEN_ENV} is not configured` })
      await delay(5000, undefined, { signal }).catch(() => {})
      continue
    }
    try {
      const read = await pollTelegram(ctx, config, signal)
      const projected = publishProgress(ctx, config)
      failures = 0
      ctx.report(SOURCE, { state: 'ready', detail: `${read} updates, ${projected} progress notices`, at: new Date().toISOString() })
    } catch (error) {
      if (signal.aborted) break
      failures++
      if (failures >= 3) ctx.report(SOURCE, health('error', 'pollFailures', { count: String(failures), error: String(error) }))
      await delay(5000, undefined, { signal }).catch(() => {})
    }
  }
}

export const name = 'dsh-superagent-telegram'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(telegramKind), 'telegram: source kind')
  ctx.effect(() => {
    const source = sourceContext(ctx.orchestrator, telegramKind)
    const controller = new AbortController()
    const running = watch(source, controller.signal)
      .catch(error => source.report(SOURCE, { state: 'error', detail: String(error) }))
    return async () => { controller.abort(); await running }
  })
}
