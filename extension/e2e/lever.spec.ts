// Lever (docs/ROADMAP.md, M4) on a recorded form (e2e/fixtures/lever.har.zip, scripts/record-ats.mjs): Spotify's
// apply page, with Lever's own location search and resume reading, and its posting tab (job data, no form).
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { BrowserContext, Page, Worker } from '@playwright/test'
import { FULL_PROFILE, listDocuments, recordedAttempt, seedUser } from './firestore'
import { expect, formTabId, LEVER_APPLY_URL, LEVER_POSTING_URL, openPopup, servePage, test } from './fixtures'

const APPLICATION_ID = 'lever_spotify_a7434f24-4a92-4771-9a5e-82d3f73da02f'
const FILL_TIMEOUT_MS = 45_000
/** Long enough for the fill's follow-up pass to finish: Submit is blocked while one writes. */
const SETTLE_MS = 2_000
const CHECK_TIMEOUT_MS = 30_000
const KEYWORD_PDF = readFileSync(new URL('./fixtures/resume-keywords.pdf', import.meta.url))

/** A question by the name of its first input (Lever's own field names, e.g. `urls[LinkedIn]`). */
const question = (job: Page, name: string) => job.locator('li.application-question', { has: job.locator(`[name="${name}"]`) })

/** The most recently opened tab: a posting tab has no form, so the content script never reports it. */
const newestTabId = (serviceWorker: Worker) =>
  serviceWorker.evaluate(async () => Math.max(...(await chrome.tabs.query({})).map((tab) => tab.id ?? -1)))

async function fillApplyPage(context: BrowserContext, serviceWorker: Worker, extensionId: string, uid: string) {
  await seedUser(uid)
  const job = await context.newPage()
  await job.goto(LEVER_APPLY_URL, { waitUntil: 'networkidle' })
  const popup = await openPopup(context, extensionId, await formTabId(serviceWorker))
  await expect(popup.getByText('Application form found on jobs.lever.co.')).toBeVisible()
  await popup.getByRole('button', { name: 'Fill' }).click()
  await expect(popup.getByRole('region', { name: 'Filled' })).toBeVisible({ timeout: FILL_TIMEOUT_MS })
  return { job, popup }
}

test("fills the recorded Spotify form, picks Lever's own location suggestion, and highlights the rest", async ({
  context, serviceWorker, extensionId, uid,
}) => {
  const { job, popup } = await fillApplyPage(context, serviceWorker, extensionId, uid)

  await expect(job.locator('input[name="name"]')).toHaveValue('Ada Lovelace')
  await expect(job.locator('input[name="email"]')).toHaveValue('ada@example.com')
  await expect(job.locator('input[name="phone"]')).toHaveValue(FULL_PROFILE.personal.phone)
  await expect(job.locator('input[name="urls[LinkedIn]"]')).toHaveValue(FULL_PROFILE.personal.linkedinUrl)
  // Lever words places its own way; its suggestion for the profile's city and country is the one picked.
  await expect(job.locator('input[name="location"]')).toHaveValue('San Francisco, CA, USA')
  await expect(job.locator('#selected-location')).not.toHaveValue('')
  await expect(question(job, 'resume').locator('.filename')).toHaveText('ada-resume.pdf')

  const attention = popup.getByRole('region', { name: 'Needs your attention' })
  // Required, but the profile has no current job.
  await expect(attention).toContainText('Current company')
  await expect(question(job, 'org')).toHaveAttribute('data-complicate-flag', '')
  await expect(attention).toContainText('Have you ever been previously employed by Spotify?')
  // Pronouns is a checkbox group: never answered, and not required, so not highlighted.
  await expect(popup.getByRole('region', { name: 'Left as is' })).toContainText('Pronouns')
})

test('records the Submit, and the thanks page this tab then reaches confirms it', async ({ context, serviceWorker, extensionId, uid }) => {
  const thanksUrl = `${LEVER_POSTING_URL}/thanks`
  await servePage(context, thanksUrl, '<!doctype html><h1>Thanks for applying</h1>')
  const { job } = await fillApplyPage(context, serviceWorker, extensionId, uid)
  await job.waitForTimeout(SETTLE_MS)

  // Lever's button only starts its captcha (blocked here): nothing is sent.
  await job.getByRole('button', { name: 'Submit application' }).click()
  // Sent twice: first with a cautious resume, then with the hash-checked one.
  const recorded = await recordedAttempt(uid, APPLICATION_ID, (attempt) =>
    attempt.status === 'needs_confirmation' && (attempt.resume as { match?: string }).match === 'verified')
  expect(recorded.resume).toMatchObject({ variantId: 'backend', filename: 'ada-resume.pdf' })
  expect((await listDocuments(`users/${uid}/applications`))[APPLICATION_ID]).toMatchObject({
    ats: 'lever',
    companySlug: 'spotify',
    jobUrl: LEVER_POSTING_URL,
    company: 'Spotify',
    role: '2027 Summer Internship, Research Scientist - PhD, Content Platform (London)',
  })

  await job.goto(thanksUrl)
  const confirmed = await recordedAttempt(uid, APPLICATION_ID, (attempt) => attempt.status === 'submitted')
  expect(confirmed.confirmedBy).toBe('ats')
})

test('checks keywords on the posting tab, which has no form', async ({ context, serviceWorker, extensionId, uid }) => {
  await seedUser(uid, { resumeFilePrefix: 'keywords-', resumeSha256: createHash('sha256').update(KEYWORD_PDF).digest('hex') })
  const job = await context.newPage()
  await job.goto(LEVER_POSTING_URL, { waitUntil: 'networkidle' })
  const popup = await openPopup(context, extensionId, await newestTabId(serviceWorker))
  await expect(popup.getByText('Open an application form on Ashby, Greenhouse or Lever to fill it.')).toBeVisible()
  await popup.getByRole('button', { name: 'Check keywords' }).click()
  const keywords = popup.getByRole('region', { name: 'Job keywords' })
  await expect(keywords).toBeVisible({ timeout: CHECK_TIMEOUT_MS })
  await expect(popup.getByRole('region', { name: 'Not found in this resume' }).getByRole('listitem').first()).toBeVisible()
})
