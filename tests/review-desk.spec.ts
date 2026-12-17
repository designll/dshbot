import { describe, expect, it } from 'vitest'
import type { ReportState, Ticket } from '../src/core/index.ts'
import { ReviewDesk, type StaleWorker } from '../src/app/review-desk.ts'
import type { Store } from '../src/app/store.ts'

function fixture() {
  const records = new Map<string, unknown>()
  const tickets: Ticket[] = []
  const store = { get: (name: string) => records.get(name), set: (name: string, value: unknown) => { records.set(name, value) },
    keys: (family: { prefix: string }) => [...records.keys()].filter(name => name.startsWith(family.prefix)),
    atomic: <T>(work: () => T) => work(), tickets: { list: () => tickets, open: () => tickets.filter(ticket => !ticket.ended),
      get: (id: string) => tickets.find(ticket => ticket.id === id) } } as unknown as Store
  return { desk: new ReviewDesk(store), tickets, store }
}
function ticket(id: string, state: ReportState, at: string): Ticket {
  return { id, title: `Task ${id}`, updatedAt: at, assignments: [{ id: 'a', state: 'running', createdAt: at,
    report: { state, summary: `${state} result`, at } }] } as Ticket
}

describe('Review Desk', () => {
  it('keeps one review case per report and orders urgent unassessed work first', () => {
    const { desk, tickets } = fixture()
    tickets.push(ticket('a', 'progress', '2026-01-01T00:00:00Z'), ticket('b', 'blocked', '2026-01-01T00:00:01Z'))
    expect(desk.list().map(item => item.ticketId)).toEqual(['b', 'a'])
    const first = desk.observe(tickets[0]!)!
    expect(desk.observe(tickets[0]!)).toEqual(first)
    desk.assess(first.id, first.reportAt, { verdict: 'revise', reason: 'Need a check', evidence: [] })
    expect(desk.list().map(item => item.ticketId)).toEqual(['b', 'a'])
    tickets[0] = ticket('a', 'ready', '2026-01-01T00:00:02Z')
    const next = desk.observe(tickets[0]!)!
    expect(next.id).not.toBe(first.id)
    expect(desk.get(first.id)?.review?.verdict).toBe('revise')
    expect(() => desk.assess(first.id, first.reportAt, { verdict: 'pass', reason: 'old', evidence: ['old result'] })).toThrow('newer')
    expect(desk.list().map(item => item.id)).toEqual([desk.observe(tickets[1]!)!.id, next.id])
    expect(desk.history('a').map(item => item.id)).toEqual([next.id, first.id])
  })

  it('records human correction without auto activating the learned practice', () => {
    const { desk, tickets } = fixture()
    tickets.push(ticket('a', 'ready', '2026-01-01T00:00:00Z'))
    const item = desk.observe(tickets[0]!)!
    expect(() => desk.assess(item.id, 'old report', { verdict: 'pass', reason: 'done', evidence: ['check'] })).toThrow('Report version changed')
    desk.assess(item.id, item.reportAt, { verdict: 'pass', reason: 'test passed', evidence: ['test log'] })
    const corrected = desk.feedback(item.id, { verdict: 'revise', reason: 'Missing deployment check', evidence: ['server status'],
      practice: 'Check service health after deployment' })
    expect(corrected.human?.verdict).toBe('revise')
    expect(desk.calibration()).toMatchObject({ labelled: 1, compared: 1, agreed: 0,
      disagreements: [{ reviewId: item.id, router: 'pass', human: 'revise', reason: 'Missing deployment check' }] })
    expect(desk.practices()[0]).toMatchObject({ state: 'proposed', sourceCaseId: item.id })
    const proposal = desk.proposePractice([item.id], 'Check deployment health before passing a task')
    expect(proposal).toMatchObject({ state: 'proposed', sourceCaseIds: [item.id] })
    expect(desk.proposePractice([item.id], proposal.text).id).toBe(proposal.id)
    expect(() => desk.proposePractice(['unknown'], 'Invented')).toThrow('human feedback')
    expect(() => desk.assess(item.id, item.reportAt, { verdict: 'pass', reason: 'override', evidence: ['x'] })).toThrow('person')
    expect(desk.decidePractice(corrected.human!.practiceId!, 'active').state).toBe('active')
    expect(() => desk.feedback(item.id, { verdict: 'pass', reason: 'duplicate', evidence: [] })).toThrow('already recorded')
  })

  it('hides an old report while a replacement assignment has no report', () => {
    const { desk, tickets } = fixture()
    tickets.push(ticket('a', 'failed', '2026-01-01T00:00:00Z'))
    const old = desk.observe(tickets[0]!)!
    tickets[0] = { ...tickets[0]!, assignments: [...tickets[0]!.assignments,
      { id: 'b', state: 'pending', createdAt: '2026-01-01T00:00:01Z' }] } as Ticket
    expect(desk.list()).toEqual([])
    expect(() => desk.assess(old.id, old.reportAt, { verdict: 'pass', reason: 'stale', evidence: [] })).toThrow('newer')
    expect(desk.history('a').map(item => item.id)).toEqual([old.id])
  })

  it('notifies once per stale update and skips work waiting on a person', () => {
    const { desk, tickets, store } = fixture()
    const start = '2026-01-01T00:00:00Z', at = Date.parse(start)
    tickets.push(ticket('working', 'progress', start), ticket('idle', 'waiting', start), ticket('person', 'ready', start))
    const notices: StaleWorker[] = []
    expect(desk.scanStale(item => notices.push(item), at + 9 * 60_000)).toBe(0)
    expect(desk.scanStale(item => notices.push(item), at + 11 * 60_000)).toBe(1)
    expect(notices.map(item => item.ticketId)).toEqual(['idle'])
    expect(desk.scanStale(item => notices.push(item), at + 31 * 60_000)).toBe(1)
    expect(notices.map(item => item.ticketId)).toEqual(['idle', 'working'])
    expect(new ReviewDesk(store).scanStale(item => notices.push(item), at + 32 * 60_000)).toBe(0)
    tickets[0] = { ...tickets[0]!, updatedAt: new Date(at + 32 * 60_000).toISOString() }
    expect(desk.scanStale(item => notices.push(item), at + 63 * 60_000)).toBe(1)
    expect(notices.at(-1)?.ticketId).toBe('working')
  })
})
