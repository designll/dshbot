import { describe, expect, it, vi } from 'vitest'
import type { QQBot, QQBotInboundMessage } from '@tencent-connect/qqbot-nodejs'
import type { SourceContext } from '../src/sources/host.ts'
import { handleQQMessage, publishQQProgress, qqTrigger } from '../src/sources/qq.ts'
import { KV } from '../src/kv.ts'

const message = (content: string, id = 'M1', user = 'OPENID_A') => ({
  kind: 'c2c', author: { id: user, isBot: false }, senderId: user, content, messageId: id,
  timestamp: '2026-12-09T00:00:00.000Z', replyTarget: { scope: 'c2c', targetId: user, msgId: id },
}) as QQBotInboundMessage

describe('QQ private-chat Source', () => {
  it('makes replayed messages stable and rejects bot and group messages', () => {
    const first = qqTrigger(message('检查服务'))!
    expect(qqTrigger(message('检查服务'))?.id).toBe(first.id)
    expect(qqTrigger(message('另一项任务', 'M2'))?.id).not.toBe(first.id)
    expect(first.channel?.address.userOpenid).toBe('OPENID_A')
    expect(qqTrigger({ ...message('检查服务'), kind: 'group' })).toBeUndefined()
    expect(qqTrigger({ ...message('检查服务'), author: { id: 'OPENID_A', isBot: true } })).toBeUndefined()
  })

  it('lets a user discover their OpenID but gates tasks by chat and setup', async () => {
    const sent: string[] = []
    const received: unknown[] = []
    const sendText = vi.fn(async (_target: unknown, text: string) => { sent.push(text); return { id: 'R1', timestamp: 1 } })
    const bot = { sendText } as unknown as Pick<QQBot, 'sendText'>
    let allowed = false, configured = false
    const ctx = { config: () => ({ chatIds: allowed ? [{ id: 'OPENID_A' }] : [] }), configured: () => configured,
      receive: (trigger: unknown) => { received.push(trigger) }, threads: { describe: () => undefined },
      tickets: { open: () => [] } } as unknown as SourceContext
    await handleQQMessage(ctx, bot, message('/whoami'))
    expect(sent[0]).toContain('OPENID_A')
    await handleQQMessage(ctx, bot, message('检查服务'))
    expect(received).toHaveLength(0)
    allowed = true
    await handleQQMessage(ctx, bot, message('检查服务'))
    expect(sent.at(-1)).toContain('GitHub')
    configured = true
    await handleQQMessage(ctx, bot, message('你好'))
    expect(sent.at(-1)).toContain('直接描述要做的任务')
    expect(received).toHaveLength(0)
    await handleQQMessage(ctx, bot, message('/help'))
    expect(sent.at(-1)).toContain('/status')
    expect(received).toHaveLength(0)
    await handleQQMessage(ctx, bot, message('检查服务'))
    expect(received).toHaveLength(1)
  })

  it('sends only reviewed progress and keeps two passive replies for each ticket', () => {
    const records = new Map<string, unknown>()
    const notices: unknown[] = []
    const ticket = { id: 'T1', title: '检查服务', channels: [{ source: 'qq', address: { userOpenid: 'OPENID_A', messageId: 'M1' } }],
      assignments: [{ report: { state: 'progress', summary: '已经连接服务器', at: '2026-12-09T00:00:00.000Z' } }] }
    const ctx = { tickets: { open: () => [ticket] }, state: { get: (key: string) => records.get(key),
      set: (key: string, value: unknown) => { records.set(key, value) } },
    notify: (item: unknown) => { notices.push(item) }, atomic: (work: () => void) => work() } as unknown as SourceContext
    const config = { chatIds: [{ id: 'OPENID_A' }] }
    expect(publishQQProgress(ctx, config)).toBe(0)
    records.set(KV.review.latest('T1'), 'R1')
    records.set(KV.review.case('R1'), { reportAt: '2026-12-09T00:00:00.000Z', reportState: 'progress',
      summary: '已经连接服务器', review: { verdict: 'pass' } })
    expect(publishQQProgress(ctx, config)).toBe(1)
    expect(publishQQProgress(ctx, config)).toBe(0)
    ticket.assignments.push({ report: { state: 'progress', summary: '第二个进度', at: '2026-12-09T00:01:00.000Z' } })
    records.set(KV.review.case('R1'), { reportAt: '2026-12-09T00:01:00.000Z', reportState: 'progress',
      summary: '第二个进度', review: { verdict: 'pass' } })
    expect(publishQQProgress(ctx, config)).toBe(1)
    ticket.assignments.push({ report: { state: 'progress', summary: '第三个进度', at: '2026-12-09T00:02:00.000Z' } })
    records.set(KV.review.case('R1'), { reportAt: '2026-12-09T00:02:00.000Z', reportState: 'progress',
      summary: '第三个进度', review: { verdict: 'pass' } })
    expect(publishQQProgress(ctx, config)).toBe(0)
    expect(notices).toHaveLength(2)
  })
})
