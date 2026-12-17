/** QQ Open Platform private-chat Source for Superagent Tickets. */
import { setTimeout as delay } from 'node:timers/promises'
import { QQBot, type QQBotInboundMessage, type ReplyTarget } from '@tencent-connect/qqbot-nodejs'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { key, latestReport, threadKey, type OutboundMessage, type Trigger } from '../core/index.ts'
import { checkedImText, IM_WORDS, wordCount } from '../infra/text.ts'
import { KV } from '../kv.ts'
import { health, sourceContext, type SourceContext } from './host.ts'
import type { SourceKind } from './kind.ts'

export const SOURCE = 'qq'
const APP_ID_ENV = 'DBOT_QQ_APP_ID'
const APP_SECRET_ENV = 'DBOT_QQ_APP_SECRET'
const ConfigSchema = z.object({ chatIds: z.array(z.object({ id: z.string().min(1) }).strict()).default([]) }).strict()
export type QQConfig = z.infer<typeof ConfigSchema>
const accepts = (config: QQConfig, id: string): boolean => config.chatIds.some(chat => chat.id === id)
const now = (): string => new Date().toISOString()
const helpText = '你好，我是 Superagent 的 QQ 入口。请直接描述要做的任务，例如“检查服务状态并报告结果”。发送 /status 查看进行中的工单，发送 /whoami 查看你的 OpenID。'
const isHelp = (text: string): boolean => ['/start', '/help', '帮助', '你是谁', '你能做什么', '怎么用'].includes(text.toLowerCase())
const isGreeting = (text: string): boolean => /^(你好|您好|嗨|hi|hello|在吗|在不在|早上好|下午好|晚上好)[！!。.？?~～]*$/i.test(text)

/** One process has one QQ gateway connection; outbound messages reuse its authenticated SDK client. */
let activeBot: QQBot | undefined

export const qqKind: SourceKind<QQConfig> = {
  kind: SOURCE,
  title: { zh: 'QQ Bot', en: 'QQ Bot' },
  description: { zh: '从已授权的 QQ 私聊接收任务并回复工单进度。', en: 'Receives work from authorized QQ private chats and replies with Ticket progress.' },
  schema: ConfigSchema,
  fields: [{ key: 'chatIds', type: 'rows', label: { zh: '允许的 QQ 私聊', en: 'Allowed QQ private chats' },
    columns: [{ key: 'id', type: 'text', label: { zh: '用户 OpenID', en: 'User OpenID' } }] }],
  health: [SOURCE],
  scope: ({ meta }, config) => accepts(config, String(meta.userOpenid ?? ''))
    ? { listened: true, observed: false, row: String(meta.userOpenid) }
    : { listened: false, reason: 'chat_not_allowed' },
  channel: {
    allowed: (address, config) => accepts(config, address.userOpenid ?? ''),
    send: sendQQ,
    link: () => ({ url: '', label: { zh: 'QQ 私聊', en: 'QQ private chat' } }),
  },
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().min(1), name: z.string().max(100).optional() }).strict()).default([]) }).strict(),
    fields: [{ key: 'allowed', type: 'rows', label: { zh: '能发起工作的 QQ 用户', en: 'QQ users who may originate work' },
      columns: [{ key: 'id', type: 'text', label: { zh: '用户 OpenID', en: 'User OpenID' } },
        { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] }],
    explicit: { zh: '名单内用户在允许的 QQ 私聊中发送消息。', en: 'A listed user sends a message in an allowed QQ private chat.' },
    rows: stored => ConfigSchema.parse(stored).chatIds.map(chat => ({ id: chat.id, label: chat.id,
      note: { zh: '私聊', en: 'Private chat' },
      cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: false } })),
  },
  environment: { variables: [{ key: 'DSH_SUPERAGENT_QQ_USER', description: {
    zh: '发起工单的 QQ 用户 OpenID；其他来源的工单为空', en: 'QQ user OpenID that started the Ticket; empty for other Sources' } }],
    values: ({ trigger }) => ({ DSH_SUPERAGENT_QQ_USER: trigger?.source === SOURCE ? String(trigger.actor.id) : '' }) },
}

/** QQ's message ID and sender OpenID produce stable Trigger IDs across gateway replays. */
export function qqTrigger(message: QQBotInboundMessage): Trigger | undefined {
  if (message.kind !== 'c2c' || message.author.isBot || !message.content.trim() || !message.senderId || !message.messageId) return
  const userOpenid = message.senderId
  const messageId = message.messageId
  const thread = `${userOpenid}`
  const at = Number.isNaN(Date.parse(message.timestamp)) ? now() : new Date(message.timestamp).toISOString()
  return { id: key(SOURCE, userOpenid, messageId), source: SOURCE, threads: [{ source: SOURCE, id: thread }],
    actor: { source: SOURCE, id: userOpenid }, human: true, addressed: 'direct', at, text: message.content.trim(),
    channel: { source: SOURCE, thread: `qq:${thread}`, address: { userOpenid, messageId } },
    meta: { userOpenid, messageId } }
}

export async function handleQQMessage(ctx: SourceContext, bot: Pick<QQBot, 'sendText'>, message: QQBotInboundMessage): Promise<void> {
  const trigger = qqTrigger(message)
  if (!trigger) return
  const userOpenid = message.senderId
  if (trigger.text === '/whoami') {
    await bot.sendText(message.replyTarget, `你的 QQ OpenID：${userOpenid}`)
    return
  }
  const config = ctx.config<QQConfig>(SOURCE)
  if (!config || !accepts(config, userOpenid)) return
  if (trigger.text === '/status') {
    const tickets = ctx.tickets.open().filter(ticket => ticket.channels.some(channel => channel.source === SOURCE && channel.address.userOpenid === userOpenid))
    const text = tickets.length ? tickets.slice(0, 5).map(ticket => {
      const report = latestReport(ticket)
      return `${ticket.id.slice(0, 8)} ${ticket.title.slice(0, 32)} · ${report?.state ?? 'queued'}`
    }).join('\n') : '没有进行中的工单。'
    await bot.sendText(message.replyTarget, text)
    return
  }
  if (!ctx.configured()) {
    await bot.sendText(message.replyTarget, 'QQ 入口已连接；Superagent 仍待完成 GitHub 执行账号设置。请稍后重发任务。')
    return
  }
  if (isHelp(trigger.text) || isGreeting(trigger.text)) {
    await bot.sendText(message.replyTarget, helpText)
    return
  }
  await ctx.receive(trigger)
  ctx.threads.describe(threadKey(trigger.threads[0]!), { label: message.content.slice(0, 60) })
}

/** QQ passive replies use the incoming message ID; expired anchors may need a quota-limited proactive fallback. */
export async function sendQQ(_host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const bot = activeBot
  if (!bot) throw new Error('QQ gateway is not connected')
  const { userOpenid, messageId } = message.channel.address
  if (!userOpenid || !messageId) throw new Error('Missing QQ reply address')
  const prefix = message.ticketId ? `[dbot:${message.ticketId}]\n` : ''
  const text = prefix + checkedImText(message.text)
  const target: ReplyTarget = { scope: 'c2c', targetId: userOpenid, msgId: messageId }
  try {
    await bot.sendText(target, text)
  } catch (error) {
    const code = (error as { bizCode?: unknown }).bizCode
    if (typeof code !== 'number' || ![304103, 40034005, 40034026, 40034128].includes(code)) throw error
    await bot.sendText({ scope: 'c2c', targetId: userOpenid }, text)
  }
  return 'sent'
}

/** Publish no more than two reviewed progress reports per Ticket, leaving QQ reply capacity for the result. */
export function publishQQProgress(ctx: SourceContext, config: QQConfig): number {
  let count = 0
  for (const ticket of ctx.tickets.open()) {
    const channel = ticket.channels.find(item => item.source === SOURCE && accepts(config, item.address.userOpenid ?? ''))
    const report = ticket.assignments.at(-1)?.report
    if (!channel || !report || report.state !== 'progress' || !report.summary.trim()) continue
    const reviewId = ctx.state.get(KV.review.latest(ticket.id))
    const review = reviewId && ctx.state.get(KV.review.case(reviewId))
    if (!review || review.reportAt !== report.at || review.summary !== report.summary
      || review.reportState !== report.state || (review.human?.verdict ?? review.review?.verdict) !== 'pass') continue
    const version = `${report.at}:${report.summary}`
    if (ctx.state.get(KV.qq.progress(ticket.id)) === version || (ctx.state.get(KV.qq.progressCount(ticket.id)) ?? 0) >= 2) continue
    const heading = `进度 · ${ticket.title.slice(0, 60)}\n`
    let summary = report.summary.slice(0, 280)
    while (summary && wordCount(heading + summary) > IM_WORDS) summary = summary.slice(0, -20)
    ctx.atomic(() => {
      ctx.notify({ id: key('qq-progress', ticket.id, version), kind: 'notice', text: heading + summary, channel, ticketId: ticket.id })
      ctx.state.set(KV.qq.progress(ticket.id), version)
      ctx.state.set(KV.qq.progressCount(ticket.id), (ctx.state.get(KV.qq.progressCount(ticket.id)) ?? 0) + 1)
    })
    count++
  }
  return count
}

async function watch(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  await ctx.ready
  while (!signal.aborted) {
    const config = ctx.config<QQConfig>(SOURCE)
    const appId = process.env[APP_ID_ENV]
    const appSecret = process.env[APP_SECRET_ENV]
    if (!config || !appId || !appSecret) {
      ctx.report(SOURCE, !config ? health('paused', 'sourceOff') : { state: 'paused', detail: 'DBOT_QQ_APP_ID and DBOT_QQ_APP_SECRET are required' })
      await delay(5000, undefined, { signal }).catch(() => {})
      continue
    }
    const bot = new QQBot({ appId, appSecret, reconnect: { maxAttempts: 8 } })
    activeBot = bot
    bot.on('ready', () => ctx.report(SOURCE, ctx.configured()
      ? { state: 'ready', detail: 'QQ gateway connected', at: now() }
      : health('paused', 'setupPending')))
    bot.on('resumed', () => ctx.report(SOURCE, ctx.configured()
      ? { state: 'ready', detail: 'QQ gateway resumed', at: now() }
      : health('paused', 'setupPending')))
    bot.on('disconnected', () => ctx.report(SOURCE, { state: 'starting', detail: 'QQ gateway reconnecting' }))
    bot.on('error', () => ctx.report(SOURCE, { state: 'error', detail: 'QQ gateway error; reconnecting' }))
    bot.on('message', async (_event, message) => { await handleQQMessage(ctx, bot, message) })
    const running = bot.start(signal).then(() => ({ ok: true }), () => ({ ok: false }))
    try {
      while (!signal.aborted && ctx.config<QQConfig>(SOURCE) && process.env[APP_ID_ENV] === appId && process.env[APP_SECRET_ENV] === appSecret) {
        const ended = await Promise.race([running.then(() => true), delay(5000, false, { signal }).catch(() => false)])
        if (ended) break
        if (ctx.configured()) publishQQProgress(ctx, config)
      }
    } finally {
      bot.stop()
      const outcome = await running
      if (activeBot === bot) activeBot = undefined
      if (!outcome.ok && !signal.aborted) ctx.report(SOURCE, { state: 'error', detail: 'QQ gateway stopped; retrying' })
    }
    if (!signal.aborted) await delay(5000, undefined, { signal }).catch(() => {})
  }
}

export const name = 'dsh-superagent-qq'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(qqKind), 'qq: source kind')
  ctx.effect(() => {
    const source = sourceContext(ctx.orchestrator, qqKind)
    const controller = new AbortController()
    const running = watch(source, controller.signal)
      .catch(() => source.report(SOURCE, { state: 'error', detail: 'QQ Source stopped unexpectedly' }))
    return async () => { controller.abort(); activeBot?.stop(); await running }
  })
}
