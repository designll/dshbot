import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SourceContext } from '../src/sources/host.ts'
import { pollTelegram, publishProgress, rootMessage, telegramTrigger } from '../src/sources/telegram.ts'
import { KV } from '../src/kv.ts'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const incoming = (messageId: number, reply?: { message_id: number; text?: string }) => ({
  message_id: messageId, date: 1_700_000_000, text: '继续检查',
  chat: { id: 42, type: 'private' }, from: { id: 42, is_bot: false },
  ...(reply ? { reply_to_message: reply } : {}),
})

describe('Telegram task routing', () => {
  it('keeps separate requests in separate threads and gives replayed messages stable IDs', () => {
    const first = telegramTrigger(incoming(100), '100')!
    const next = telegramTrigger(incoming(101), '101')!
    expect(first.threads[0]?.id).not.toBe(next.threads[0]?.id)
    expect(telegramTrigger(incoming(100), '100')?.id).toBe(first.id)
    expect(first.channel?.address.rootMessageId).toBe('100')
  })

  it('routes a reply with a ticket marker to that ticket and never crosses chats', () => {
    const ticket = { channels: [{ source: 'telegram', address: { chatId: '42', rootMessageId: '100' } }] }
    const ctx = { state: { get: () => undefined }, tickets: { get: (id: string) => id === 'T1' ? ticket : undefined } } as unknown as Pick<SourceContext, 'state' | 'tickets'>
    expect(rootMessage(ctx, incoming(103, { message_id: 102, text: '[dbot:T1]\n已接收' }))).toBe('100')
    expect(rootMessage(ctx, { ...incoming(103, { message_id: 102, text: '[dbot:T1]' }), chat: { id: 99, type: 'private' } })).toBe('102')
  })

  it('publishes only a passed version of worker progress once', () => {
    const records = new Map<string, unknown>()
    const notices: unknown[] = []
    const ticket = { id: 'T1', title: '检查服务', channels: [{ source: 'telegram', thread: 'telegram:42:100',
      address: { chatId: '42', messageId: '100' } }], assignments: [{ report: { state: 'progress', summary: '已经连接服务器', at: '2026-12-08T00:00:00.000Z' } }] }
    const ctx = { tickets: { open: () => [ticket] }, state: { get: (key: string) => records.get(key),
      set: (key: string, value: unknown) => { records.set(key, value) } },
    notify: (message: unknown) => { notices.push(message) }, atomic: (work: () => void) => work() } as unknown as SourceContext
    const config = { chatIds: [{ id: '42' }], pollSeconds: 20 }
    expect(publishProgress(ctx, config)).toBe(0)
    records.set(KV.review.latest('T1'), 'R1')
    records.set(KV.review.case('R1'), { reportAt: '2026-12-08T00:00:00.000Z', reportState: 'progress',
      summary: '已经连接服务器', review: { verdict: 'revise' } })
    expect(publishProgress(ctx, config)).toBe(0)
    records.set(KV.review.case('R1'), { reportAt: '2026-12-08T00:00:00.000Z', reportState: 'progress',
      summary: '已经连接服务器', human: { verdict: 'pass' } })
    expect(publishProgress(ctx, config)).toBe(1)
    expect(publishProgress(ctx, config)).toBe(0)
    expect(notices).toHaveLength(1)
    ticket.assignments.push({ report: { state: 'progress', summary: '未审的新进度', at: '2026-12-08T00:00:01.000Z' } })
    expect(publishProgress(ctx, config)).toBe(0)
  })

  it('persists the update cursor after accepted, ignored and malformed messages', async () => {
    vi.stubEnv('DBOT_TELEGRAM_TOKEN', '123:dummy')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, result: [
      { update_id: 10, message: incoming(100) },
      { update_id: 11, message: { ...incoming(101), chat: { id: 99, type: 'private' } } },
      { update_id: 12, message: { text: 'malformed' } },
    ] }), { status: 200, headers: { 'content-type': 'application/json' } })))
    const records = new Map<string, unknown>()
    const received: unknown[] = []
    const ctx = { state: { get: (key: string) => records.get(key), set: (key: string, value: unknown) => { records.set(key, value) } },
      tickets: { get: () => undefined }, receive: (trigger: unknown) => { received.push(trigger) },
      threads: { describe: () => undefined } } as unknown as SourceContext
    expect(await pollTelegram(ctx, { chatIds: [{ id: '42' }], pollSeconds: 20 })).toBe(3)
    expect(received).toHaveLength(1)
    expect(records.get(KV.telegram.offset)).toBe(13)
  })
})
