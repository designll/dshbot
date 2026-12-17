/** Durable review queue between worker reports, the router and a person. */
import { key, ticketStage, type ReportState, type Ticket } from '../core/index.ts'
import { KV } from '../kv.ts'
import type { Store } from './store.ts'

export type ReviewVerdict = 'pass' | 'revise' | 'escalate'
export interface ReviewAssessment {
  verdict: ReviewVerdict
  reason: string
  evidence: string[]
  at: string
}
export interface ReviewFeedback extends ReviewAssessment { practiceId?: string }
export interface ReviewCase {
  id: string
  ticketId: string
  title: string
  reportAt: string
  reportState: ReportState
  summary: string
  createdAt: string
  review?: ReviewAssessment
  human?: ReviewFeedback
}
export interface ReviewPractice {
  id: string
  text: string
  sourceCaseId: string
  sourceCaseIds?: string[]
  createdAt: string
  state: 'proposed' | 'active' | 'retired'
  decidedAt?: string
}
export interface StaleWorker {
  ticketId: string
  title: string
  stage: 'idle' | 'working'
  updatedAt: string
  minutes: number
}
export interface ReviewCalibration {
  labelled: number
  compared: number
  agreed: number
  disagreements: Array<{ reviewId: string; ticketId: string; title: string; router: ReviewVerdict; human: ReviewVerdict;
    reason: string; at: string }>
}
type ReviewStore = Pick<Store, 'get' | 'set' | 'keys' | 'atomic' | 'tickets'>
const now = () => new Date().toISOString()
const priority: Record<ReportState, number> = { blocked: 0, failed: 0, ready: 1, waiting: 2, progress: 3, dropped: 4 }

/** Owns report review cases, human feedback and approved review practices in the shared Store. */
export class ReviewDesk {
  private lastStaleScan = 0
  constructor(private readonly store: ReviewStore) {}

  /** Claim each stale worker update once, even across restarts, and enqueue its notice in the same transaction. */
  scanStale(notify: (item: StaleWorker) => void, at = Date.now()): number {
    if (at - this.lastStaleScan < 60_000) return 0
    this.lastStaleScan = at
    let count = 0
    for (const ticket of this.store.tickets.open()) {
      const stage = ticketStage(ticket)
      if (stage.stage !== 'idle' && !(stage.stage === 'working' && !stage.action)) continue
      const updated = Date.parse(ticket.updatedAt)
      const age = at - updated
      const after = stage.stage === 'idle' ? 10 * 60_000 : 30 * 60_000
      if (!Number.isFinite(updated) || age < after) continue
      this.store.atomic(() => {
        if (this.store.get(KV.review.stale(ticket.id)) === ticket.updatedAt) return
        this.store.set(KV.review.stale(ticket.id), ticket.updatedAt)
        notify({ ticketId: ticket.id, title: ticket.title, stage: stage.stage, updatedAt: ticket.updatedAt,
          minutes: Math.floor(age / 60_000) })
        count++
      })
    }
    return count
  }

  /** Captures each observed report version. A repeated event leaves the review and human feedback intact. */
  observe(ticket: Ticket): ReviewCase | undefined {
    const report = ticket.assignments.at(-1)?.report
    if (!report) return undefined
    const id = key('review', ticket.id, report.at, report.state, report.summary)
    const existing = this.store.get(KV.review.case(id))
    if (existing) return existing
    return this.store.atomic(() => {
      const again = this.store.get(KV.review.case(id))
      if (again) return again
      const item: ReviewCase = { id, ticketId: ticket.id, title: ticket.title, reportAt: report.at,
        reportState: report.state, summary: report.summary, createdAt: now() }
      this.store.set(KV.review.case(id), item)
      this.store.set(KV.review.latest(ticket.id), id)
      return item
    })
  }

  /** Reconcile reports written outside the worker report tool, such as executor failures after a restart. */
  sync(): void { for (const ticket of this.store.tickets.list()) this.observe(ticket) }

  get(id: string): ReviewCase | undefined { return this.store.get(KV.review.case(id)) }
  list(limit = 50): ReviewCase[] {
    this.sync()
    return this.store.keys(KV.review.latest).flatMap(name => {
      const id = this.store.get(name)
      const item = id ? this.get(id) : undefined
      const current = item && this.store.tickets.get(item.ticketId)
      return item && current && this.observe(current)?.id === item.id ? [item] : []
    })
      .sort((a, b) => {
        const aOpen = a.human ? 2 : a.review ? 1 : 0, bOpen = b.human ? 2 : b.review ? 1 : 0
        return aOpen - bOpen || priority[a.reportState] - priority[b.reportState] || b.reportAt.localeCompare(a.reportAt)
      }).slice(0, Math.max(0, Math.min(limit, 100)))
  }
  history(ticketId: string): ReviewCase[] {
    return this.store.keys(KV.review.case).flatMap(name => this.store.get(name) ?? [])
      .filter(item => item.ticketId === ticketId).sort((a, b) => b.reportAt.localeCompare(a.reportAt))
  }
  practices(): ReviewPractice[] {
    return this.store.keys(KV.review.practice).flatMap(name => this.store.get(name) ?? [])
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
  /** Measure verdict agreement using only cases a person actually labelled. Reasons stay visible for correction. */
  calibration(limit = 10): ReviewCalibration {
    const labelled = this.store.keys(KV.review.case).flatMap(name => this.store.get(name) ?? [])
      .filter(item => item.human)
    const compared = labelled.filter(item => item.review)
    return { labelled: labelled.length, compared: compared.length,
      agreed: compared.filter(item => item.review!.verdict === item.human!.verdict).length,
      disagreements: compared.filter(item => item.review!.verdict !== item.human!.verdict)
        .sort((a, b) => b.human!.at.localeCompare(a.human!.at)).slice(0, Math.max(0, Math.min(limit, 50)))
        .map(item => ({ reviewId: item.id, ticketId: item.ticketId, title: item.title, router: item.review!.verdict,
          human: item.human!.verdict, reason: item.human!.reason, at: item.human!.at })) }
  }
  /** Router judgement is advisory; it cannot replace a person's feedback or approve a reusable practice. */
  assess(id: string, reportAt: string, input: Omit<ReviewAssessment, 'at'>): ReviewCase {
    return this.store.atomic(() => {
      const item = this.get(id)
      if (!item) throw new Error('Unknown review case')
      if (item.reportAt !== reportAt) throw new Error('Report version changed; read the review case again')
      const current = this.store.tickets.get(item.ticketId)
      if (!current || this.observe(current)?.id !== id) throw new Error('A newer worker report exists; review that version')
      if (item.human) throw new Error('A person has already reviewed this report')
      if (item.review) throw new Error('This report was already assessed')
      const updated = { ...item, review: { ...input, at: now() } }
      this.store.set(KV.review.case(id), updated)
      return updated
    })
  }
  /** Human feedback is the sole source of a proposed reusable review practice. */
  feedback(id: string, input: Omit<ReviewAssessment, 'at'> & { practice?: string }): ReviewCase {
    return this.store.atomic(() => {
      const item = this.get(id)
      if (!item) throw new Error('Unknown review case')
      if (item.human) throw new Error('Human feedback already recorded for this report')
      const practiceId = input.practice ? key('practice', id, input.practice) : undefined
      if (practiceId) this.store.set(KV.review.practice(practiceId), { id: practiceId, text: input.practice!, sourceCaseId: id,
        state: 'proposed', createdAt: now() })
      const updated: ReviewCase = { ...item, human: { verdict: input.verdict, reason: input.reason, evidence: input.evidence,
        at: now(), ...(practiceId ? { practiceId } : {}) } }
      this.store.set(KV.review.case(id), updated)
      return updated
    })
  }
  /** The Router can distill labelled human examples into a proposal, never an active instruction. */
  proposePractice(caseIds: string[], text: string): ReviewPractice {
    return this.store.atomic(() => {
      const ids = [...new Set(caseIds)]
      if (!ids.length || ids.some(id => !this.get(id)?.human)) throw new Error('Every source case needs human feedback')
      const id = key('practice', ids.join(','), text)
      const existing = this.store.get(KV.review.practice(id))
      if (existing) return existing
      const practice: ReviewPractice = { id, text, sourceCaseId: ids[0]!, sourceCaseIds: ids,
        state: 'proposed', createdAt: now() }
      this.store.set(KV.review.practice(id), practice)
      return practice
    })
  }
  /** Only a human management request may activate or retire a practice. */
  decidePractice(id: string, state: 'active' | 'retired'): ReviewPractice {
    return this.store.atomic(() => {
      const practice = this.store.get(KV.review.practice(id))
      if (!practice) throw new Error('Unknown review practice')
      const updated: ReviewPractice = { ...practice, state, decidedAt: now() }
      this.store.set(KV.review.practice(id), updated)
      return updated
    })
  }
}
