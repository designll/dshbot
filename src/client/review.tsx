/** Human review queue and practice approval page. */
import { useState, type FormEvent } from 'react'
import type { ReviewAssessment, ReviewCase, ReviewPractice, ReviewVerdict } from '../app/review-desk.ts'
import { usePoll } from './api.ts'
import { Button, Tag } from './controls.tsx'
import { useAction, usePanel, usePanelData } from './provider.tsx'
import { PageHead, Section, Hint, MarkdownLite, When } from './widgets.tsx'

function Verdict({ assessment, human = false }: { assessment?: ReviewAssessment; human?: boolean }) {
  const { t } = usePanel()
  if (!assessment) return <Tag tone="warning">{t('reviewPending')}</Tag>
  return <div className="dt-review-verdict">
    <Tag tone={assessment.verdict === 'pass' ? 'success' : assessment.verdict === 'revise' ? 'warning' : 'danger'}>
      {t(`review.${assessment.verdict}`)}</Tag>
    <span>{assessment.reason}</span>
    {!!assessment.evidence.length && <ul>{assessment.evidence.map((item, index) => <li key={index}>{item}</li>)}</ul>}
    {human && <When at={assessment.at} />}
  </div>
}

function CaseRow({ item }: { item: ReviewCase }) {
  const { t, navigate } = usePanel()
  return <li className="dt-row dt-link"><div className="dt-row-main">
    <div className="dt-row-title"><button className="dt-open" type="button" onClick={() => navigate({ page: 'review', id: item.id })}>
      {item.title}</button></div>
    <div className="dt-row-meta"><span>{item.reportState}</span><When at={item.reportAt} />
      <span>{item.human ? t(`review.${item.human.verdict}`) : item.review ? t(`review.${item.review.verdict}`) : t('reviewPending')}</span></div>
    <p className="dt-hint">{item.summary.slice(0, 220)}</p>
  </div></li>
}

function PracticeRow({ item, reload }: { item: ReviewPractice; reload: () => Promise<void> }) {
  const { t, call, notify } = usePanel()
  const action = useAction(async (state: 'active' | 'retired') => {
    await call('POST review-practices/:id/decision', { id: item.id, body: { state } })
    notify(t('saved'))
  }, { reload })
  return <li className="dt-row"><div className="dt-row-main"><div className="dt-row-title">{item.text}</div>
    <div className="dt-row-meta"><Tag tone={item.state === 'active' ? 'success' : 'neutral'}>
      {t(item.state === 'active' ? 'reviewPracticeActive' : item.state === 'retired' ? 'reviewPracticeRetired' : 'reviewPracticeProposed')}
    </Tag><When at={item.createdAt} /></div></div>
    <div className="dt-row-actions">{item.state !== 'active' && <Button variant="outline" size="sm" disabled={action.busy}
      onClick={() => { void action.run('active') }}>{t('reviewActivate')}</Button>}
      {item.state === 'active' && <Button variant="outline" size="sm" disabled={action.busy}
        onClick={() => { void action.run('retired') }}>{t('reviewRetire')}</Button>}</div>
  </li>
}

function ReviewList() {
  const { t, call, navigate } = usePanel()
  const { restarts } = usePanelData()
  const cases = usePoll(() => call('GET reviews'), [call, restarts])
  const practices = usePoll(() => call('GET review-practices'), [call, restarts])
  const calibration = usePoll(() => call('GET review-calibration'), [call, restarts])
  return <>
    <PageHead title={t('tab.review')} />
    <Hint>{t('reviewIntro')}</Hint>
    {cases.error && <p className="dt-error" role="alert">{cases.error.message}</p>}
    <Section title={t('tab.review')} count={cases.data?.length ?? 0}>
      {cases.data?.length ? <ul className="dt-list">{cases.data.map(item => <CaseRow key={item.id} item={item} />)}</ul>
        : <Hint>{cases.data ? t('none') : t('loading')}</Hint>}
    </Section>
    <Section title={t('reviewCalibration')}>
      {calibration.error && <p className="dt-error" role="alert">{calibration.error.message}</p>}
      {calibration.data ? <>
        <Hint>{t('reviewLabelled')}: {calibration.data.labelled} · {t('reviewCompared')}: {calibration.data.compared}
          · {t('reviewAgreed')}: {calibration.data.agreed}</Hint>
        {!!calibration.data.disagreements.length && <ul className="dt-list">{calibration.data.disagreements.map(item =>
          <li className="dt-row" key={item.reviewId}><div className="dt-row-main">
            <button className="dt-open" type="button" onClick={() => navigate({ page: 'review', id: item.reviewId })}>
              {item.title}</button>
            <p className="dt-hint">{t(`review.${item.router}`)} → {t(`review.${item.human}`)} · {item.reason}</p>
          </div></li>)}</ul>}
      </> : <Hint>{t('loading')}</Hint>}
    </Section>
    {practices.error && <p className="dt-error" role="alert">{practices.error.message}</p>}
    <Section title={t('reviewPractices')} count={practices.data?.length ?? 0}>
      {practices.data?.length ? <ul className="dt-list">{practices.data.map(item => <PracticeRow key={item.id} item={item}
        reload={practices.reload} />)}</ul> : <Hint>{practices.data ? t('none') : t('loading')}</Hint>}
    </Section>
  </>
}

function ReviewDetail({ id }: { id: string }) {
  const { t, call, navigate, notify } = usePanel()
  const { restarts } = usePanelData()
  const current = usePoll(() => call('GET reviews/:id', { id }), [call, id, restarts])
  const [verdict, setVerdict] = useState<ReviewVerdict>('revise')
  const [reason, setReason] = useState('')
  const [evidence, setEvidence] = useState('')
  const [practice, setPractice] = useState('')
  const action = useAction(async () => {
    await call('POST reviews/:id/feedback', { id, body: { verdict, reason: reason.trim(),
      evidence: evidence.split('\n').map(line => line.trim()).filter(Boolean), ...(practice.trim() ? { practice: practice.trim() } : {}) } })
    notify(t('saved'))
  }, { reload: current.reload })
  const submit = (event: FormEvent) => { event.preventDefault(); void action.run() }
  const item = current.data
  if (current.error) return <p className="dt-error" role="alert">{current.error.message}</p>
  if (!item) return <Hint>{t('loading')}</Hint>
  return <>
    <PageHead title={item.title}><Button size="sm" variant="outline" onClick={() => navigate({ page: 'execution', id: item.ticketId })}>
      {t('reviewOpenTicket')}</Button></PageHead>
    <Section title={t('reviewVerdict')}><div className="dt-review-body"><Tag tone="info">{item.reportState}</Tag>
      <When at={item.reportAt} /><MarkdownLite text={item.summary} /></div></Section>
    <Section title={t('reviewRouter')}><div className="dt-review-body"><Verdict assessment={item.review} /></div></Section>
    <Section title={t('reviewHuman')}><div className="dt-review-body">
      {item.human ? <Verdict assessment={item.human} human /> : <form className="dt-review-form" onSubmit={submit}>
        <label>{t('reviewVerdict')}<select value={verdict} onChange={event => setVerdict(event.target.value as ReviewVerdict)}>
          {(['pass', 'revise', 'escalate'] as const).map(value => <option key={value} value={value}>{t(`review.${value}`)}</option>)}</select></label>
        <label>{t('reviewReason')}<textarea required maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label>
        <label>{t('reviewEvidence')}<textarea value={evidence} onChange={event => setEvidence(event.target.value)} /></label>
        <label>{t('reviewPractice')}<textarea maxLength={1000} value={practice} onChange={event => setPractice(event.target.value)} /></label>
        <Button variant="primary" type="submit" disabled={action.busy || !reason.trim()}>{t('reviewFeedback')}</Button>
      </form>}
    </div></Section>
  </>
}

export function ReviewPage({ id }: { id?: string }) { return id ? <ReviewDetail id={id} /> : <ReviewList /> }
