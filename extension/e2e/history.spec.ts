import type { Page, Worker } from '@playwright/test'
import { type Decoded, FULL_PROFILE, listDocuments, setDocument } from './firestore'
import { expect, formTabId, openEdgeForm, openPopup, test } from './fixtures'

// The edge-case form is served at /e2e/edge-cases/application with JSON-LD id "edge-cases" (no job id in the path).
const APPLICATION_ID = 'ashby_e2e_edge-cases'
/** Long enough for the record, the confirmation and their sync to settle when nothing is expected to happen. */
const SETTLE_MS = 2_000
/** The fill's follow-up pass checks its writes this long after filling (fill.ts VERIFY_DELAY_MS, plus margin). */
const FOLLOW_UP_PASS_MS = 1_000

/** Fills, then waits out the follow-up pass for the revealed question: Submit is blocked while a pass writes. */
async function fill(popup: Page, job: Page) {
  await popup.getByRole('button', { name: 'Fill' }).click()
  await expect(popup.getByRole('region', { name: 'Filled' })).toBeVisible()
  await expect(job.locator('#conditional')).toHaveValue(FULL_PROFILE.personal.linkedinUrl)
  await job.waitForTimeout(FOLLOW_UP_PASS_MS)
}

const submit = (job: Page) => job.getByRole('button', { name: 'Submit Application' }).click()
const succeeded = (job: Page) => expect(job.getByRole('status')).toHaveText('Thanks for applying!')

/** The single attempt recorded for the edge form, once it matches `check`. */
async function recordedAttempt(uid: string, check: (attempt: Record<string, Decoded>) => boolean) {
  let attempt: Record<string, Decoded> | undefined
  await expect
    .poll(async () => {
      const attempts = Object.values(await listDocuments(`users/${uid}/applications/${APPLICATION_ID}/attempts`))
      attempt = attempts.length === 1 && check(attempts[0]) ? attempts[0] : undefined
      return attempts.length === 1 && attempt !== undefined
    }, { timeout: 15_000 })
    .toBe(true)
  return attempt!
}

const answerFor = (attempt: Record<string, Decoded>, label: string) =>
  (attempt.answers as Record<string, Decoded>[]).find((answer) => answer.label === label)

/** Makes every network call from the service worker fail, as when offline. Returns a function that restores it. */
async function takeServiceWorkerOffline(serviceWorker: Worker): Promise<() => Promise<void>> {
  await serviceWorker.evaluate(() => {
    const scope = globalThis as unknown as { fetch: typeof fetch; realFetch?: typeof fetch }
    scope.realFetch = scope.fetch
    scope.fetch = () => Promise.reject(new TypeError('Failed to fetch'))
  })
  return () =>
    serviceWorker.evaluate(() => {
      const scope = globalThis as unknown as { fetch: typeof fetch; realFetch?: typeof fetch }
      if (scope.realFetch) scope.fetch = scope.realFetch
    })
}

/** How many Submit records are waiting in the extension's local queue. */
const queuedCount = (serviceWorker: Worker) =>
  serviceWorker.evaluate(async () => ((await chrome.storage.local.get('historyQueue')).historyQueue as unknown[] | undefined)?.length ?? 0)

async function expectNoApplications(uid: string) {
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
  expect(await listDocuments(`users/${uid}/applications`)).toEqual({})
}

test('records the final answers at Submit, keeps one attempt across a blocked submit, and confirms it', async ({
  context, serviceWorker, extensionId, uid,
}) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await fill(popup, job)

  // The user clears the name and submits: the form refuses it, so the attempt stays unconfirmed.
  await job.locator('#_systemfield_name').fill('')
  await submit(job)
  await expect(job.locator('#submit-error')).toHaveText('Full Name is required.')
  await recordedAttempt(uid, (attempt) => attempt.status === 'needs_confirmation')

  // Fixed and submitted again: the same attempt gets the final values, and Ashby's success view confirms it.
  await job.locator('#_systemfield_name').fill('Ada L.')
  await submit(job)
  await succeeded(job)
  const attempt = await recordedAttempt(uid, (candidate) => candidate.status === 'submitted')
  expect(attempt.confirmedBy).toBe('ats')
  expect(answerFor(attempt, 'Full Name')).toEqual({ label: 'Full Name', state: 'answered', value: 'Ada L.' })
  // Sensitive answers keep only their state, never the value.
  expect(answerFor(attempt, 'Race')).toEqual({ label: 'Race', state: 'declined', value: null })
  expect(answerFor(attempt, 'Are you legally authorized to work in the United States?')).toMatchObject({ state: 'answered', value: null })
  expect(attempt.resume).toMatchObject({ match: 'verified', variantId: 'backend', filename: 'ada-resume.pdf' })

  const applications = await listDocuments(`users/${uid}/applications`)
  expect(Object.keys(applications)).toEqual([APPLICATION_ID])
  const application = applications[APPLICATION_ID]
  expect(application).toMatchObject({ company: 'Edge Co', role: 'Platform Engineer', jobId: 'edge-cases', companySlug: 'e2e' })
  expect(application.latest).toMatchObject({ status: 'submitted' })
  // Plain text: no markup, and no script content.
  expect(application.description).toContain('Build things')
  expect(application.description).not.toMatch(/[<>]|alert/)
})

test('a resume swapped before Submit is recorded as unknown', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await fill(popup, job)
  await job.locator('#_systemfield_resume').setInputFiles({ name: 'other.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 other') })
  await submit(job)
  await succeeded(job)
  const attempt = await recordedAttempt(uid, (candidate) => candidate.status === 'submitted')
  expect(attempt.resume).toEqual({ match: 'unknown', filename: 'other.pdf' })
})

test('nothing is recorded for a form Complicate did not fill', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await job.locator('#_systemfield_name').fill('Ada')
  await submit(job)
  await succeeded(job)
  await expectNoApplications(uid)
})

test('a success view without the user pressing Submit is never recorded', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await fill(popup, job)
  await job.evaluate(() => {
    document.querySelector('.ashby-application-form-container')?.remove()
    document.body.insertAdjacentHTML('beforeend', '<div class="ashby-application-form-success-container" role="status">Thanks</div>')
  })
  await expectNoApplications(uid)
})

test('the popup warns about an earlier application to the same job, without blocking Fill', async ({
  context, serviceWorker, extensionId, uid,
}) => {
  await setDocument(`users/${uid}/applications/${APPLICATION_ID}`, {
    ats: 'ashby',
    companySlug: 'e2e',
    jobId: 'edge-cases',
    company: 'Edge Co',
    role: 'Platform Engineer',
    jobUrl: '',
    description: '',
    latest: { attemptId: '6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', status: 'submitted', clickedAt: new Date('2026-03-02T10:00:00Z') },
  })
  const { popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await expect(popup.getByText(/^You applied to this job on /)).toBeVisible()
  await expect(popup.getByRole('button', { name: 'Fill' })).toBeEnabled()
})

test('a Submit made offline is kept and synced later', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  // Looked up now: once Ashby shows its success view, the tab no longer reports a form.
  const tabId = await formTabId(serviceWorker)
  await fill(popup, job)
  const goOnline = await takeServiceWorkerOffline(serviceWorker)

  await submit(job)
  await succeeded(job)
  await expect
    .poll(() => queuedCount(serviceWorker))
    .toBe(1)
  // (The popup can't load its profile offline, so the queue is checked directly.)
  expect(await listDocuments(`users/${uid}/applications`)).toEqual({})

  await goOnline()
  // Opening the popup syncs the queue.
  await openPopup(context, extensionId, tabId)
  await recordedAttempt(uid, (attempt) => attempt.status === 'submitted')
  await expect
    .poll(() => queuedCount(serviceWorker))
    .toBe(0)
})

test('pressing Enter submits once and records one attempt', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await fill(popup, job)
  await job.locator('#_systemfield_email').press('Enter')
  await succeeded(job)
  // recordedAttempt requires exactly one attempt: the click and submit events of one action collapse.
  await recordedAttempt(uid, (attempt) => attempt.status === 'submitted')
})

test('a new fill after a confirmed application starts a second attempt on the same job', async ({
  context, serviceWorker, extensionId, uid,
}) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await fill(popup, job)
  await submit(job)
  await succeeded(job)
  const first = await recordedAttempt(uid, (attempt) => attempt.status === 'submitted')

  await job.reload()
  const popupAgain = await openPopup(context, extensionId, await formTabId(serviceWorker))
  await fill(popupAgain, job)
  await submit(job)
  await succeeded(job)
  let attempts: Record<string, Record<string, Decoded>> = {}
  await expect
    .poll(async () => {
      attempts = await listDocuments(`users/${uid}/applications/${APPLICATION_ID}/attempts`)
      return Object.values(attempts).filter((attempt) => attempt.status === 'submitted').length
    }, { timeout: 15_000 })
    .toBe(2)
  const second = Object.entries(attempts).find(([, attempt]) => attempt.clickedAt !== first.clickedAt)
  const application = (await listDocuments(`users/${uid}/applications`))[APPLICATION_ID]
  expect(application.latest).toMatchObject({ attemptId: second?.[0], status: 'submitted' })
})

test('a Submit for a different job than the one filled in the same tab is not recorded', async ({
  context, serviceWorker, extensionId, uid,
}) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await fill(popup, job)
  // An embedded board switches jobs in place, changing only the query.
  await job.evaluate(() => history.pushState(null, '', `${location.pathname}?ashby_jid=another-job`))
  await submit(job)
  await succeeded(job)
  await expectNoApplications(uid)
})

test('a full queue refuses new records without dropping any, and the popup says so', async ({
  context, serviceWorker, extensionId, uid,
}) => {
  const QUEUE_CAPACITY = 50
  // Refused by Firestore earlier: kept (never dropped) and counted as failed.
  await serviceWorker.evaluate(
    ({ owner, capacity }) =>
      chrome.storage.local.set({
        historyQueue: Array.from({ length: capacity }, (_, index) => ({
          uid: owner,
          applicationId: `ashby_old_job-${index}`,
          attemptId: crypto.randomUUID(),
          record: null,
          status: 'submitted',
          confirmedBy: 'ats',
          revision: 0,
          failed: true,
        })),
      }),
    { owner: uid, capacity: QUEUE_CAPACITY },
  )
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await expect(popup.getByRole('status').filter({ hasText: 'not synced yet' })).toContainText(
    `${QUEUE_CAPACITY} applications couldn't be saved. New applications are not being recorded until these sync.`,
  )
  await expect(popup.getByRole('link', { name: 'See Applications' })).toBeVisible()

  await fill(popup, job)
  await submit(job)
  await succeeded(job)
  await expectNoApplications(uid)
  expect(await queuedCount(serviceWorker)).toBe(QUEUE_CAPACITY)
})
