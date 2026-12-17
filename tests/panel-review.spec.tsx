// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { zh } from '../src/client/locales.ts'
import { usePanel, mount, click, type, all, text } from './fixtures/panel.tsx'
import { server } from './fixtures/panel-server.ts'

usePanel()
it('lets a person review one worker report and approve a proposed practice separately', async () => {
  server.reviews = [{ id: 'r1', ticketId: 't1', title: 'Fix login', reportAt: '2026-09-23T00:00:00Z',
    reportState: 'ready', summary: 'Implemented login fix', createdAt: '2026-09-23T00:00:00Z',
    review: { verdict: 'pass', reason: 'Passed initial checks', evidence: ['test log'], at: '2026-09-23T00:00:01Z' } }]
  await mount()
  await click(zh['tab.review'])
  expect(text()).toContain(zh.reviewCalibration)
  expect(text()).toContain(`${zh.reviewCompared}: 0`)
  expect(text()).toContain('Fix login')
  await click('Fix login')
  await type(all('textarea')[0] as HTMLTextAreaElement, 'Missing deployment check')
  await type(all('textarea')[1] as HTMLTextAreaElement, 'Server status')
  await type(all('textarea')[2] as HTMLTextAreaElement, 'Check service health after deploy')
  await click(zh.reviewFeedback)
  expect(server.reviews[0]?.human?.verdict).toBe('revise')
  expect(server.practices[0]?.state).toBe('proposed')
  await click(zh['tab.review'])
  expect(text()).toContain(`${zh.reviewCompared}: 1`)
  await click(zh.reviewActivate)
  expect(server.practices[0]?.state).toBe('active')
  expect(server.requests.some(item => item.path === 'review-practices/p-r1/decision' && item.method === 'POST')).toBe(true)
})
