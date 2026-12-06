// Greenhouse (docs/ROADMAP.md, M4) on recorded forms (e2e/fixtures/greenhouse.har.zip, scripts/record-ats.mjs):
// Discord's form has a place search, yes/no dropdowns and Greenhouse's "demographic questions"; GitLab's has the
// classic EEOC block with its separate Hispanic/Latino question. Resume uploads go to the local stub.
import type { BrowserContext, Page, Worker } from '@playwright/test'
import { FULL_PROFILE, listDocuments, recordedAttempt, seedUser, type SeedOptions } from './firestore'
import {
  expect,
  formTabId,
  GREENHOUSE_DISCORD_URL,
  GREENHOUSE_EMBED_URL,
  GREENHOUSE_GITLAB_URL,
  openPopup,
  servePage,
  test,
} from './fixtures'

const DISCORD_APPLICATION_ID = 'greenhouse_discord_8945798002'
const WHY_DISCORD = 'question_39255646002'
const LINKEDIN = 'question_39255647002'
const AUTHORIZED = 'question_39255650002'
const GENDER = '4033064002'
const RACE = '4033065002'
const VETERAN = '4033066002'
const DISABILITY = '4033067002'
const DECLINED = "I don't wish to answer"
/** Long enough for a record, a confirmation and their sync to settle when nothing is expected to happen. */
const SETTLE_MS = 2_000
const FILL_TIMEOUT_MS = 45_000

/** A question's container (the react-select, the text input or the upload group) by its input's id. */
const question = (frame: Page | ReturnType<Page['frameLocator']>, id: string) =>
  frame.locator('.select__container, .input-wrapper', { has: frame.locator(`[id="${id}"]`) })
const chosen = (frame: Page | ReturnType<Page['frameLocator']>, id: string) => question(frame, id).locator('.select__single-value')
const resumeUpload = (frame: Page | ReturnType<Page['frameLocator']>) => frame.locator('.file-upload[aria-labelledby="upload-label-resume"]')

/**
 * Waits until Greenhouse's scripts have taken over the server-rendered form. Before that, React resets what is
 * typed and the upload does nothing (the extension then flags those fields, which is correct but not what these
 * tests check). The phone widget's `.iti` wrapper exists only once the scripts have run; every recorded form has one.
 */
const formLive = (frame: Page | ReturnType<Page['frameLocator']>) =>
  expect(frame.locator('.iti').first()).toBeAttached({ timeout: FILL_TIMEOUT_MS })

async function openForm(context: BrowserContext, serviceWorker: Worker, extensionId: string, uid: string, url: string, seed: SeedOptions = {}) {
  await seedUser(uid, seed)
  const job = await context.newPage()
  // The form only reacts once its scripts have loaded.
  await job.goto(url, { waitUntil: 'networkidle' })
  await formLive(job)
  const popup = await openPopup(context, extensionId, await formTabId(serviceWorker))
  await expect(popup.getByText('Application form found on job-boards.greenhouse.io.')).toBeVisible()
  return { job, popup }
}

async function fill(popup: Page) {
  await popup.getByRole('button', { name: 'Fill' }).click()
  await expect(popup.getByRole('region', { name: 'Filled' })).toBeVisible({ timeout: FILL_TIMEOUT_MS })
}

test('fills the recorded Discord form: dropdowns, place search, phone and resume; the rest is highlighted', async ({
  context, serviceWorker, extensionId, uid,
}) => {
  const { job, popup } = await openForm(context, serviceWorker, extensionId, uid, GREENHOUSE_DISCORD_URL)
  await fill(popup)

  await expect(job.locator('#first_name')).toHaveValue('Ada')
  await expect(job.locator('#last_name')).toHaveValue('Lovelace')
  await expect(job.locator('#email')).toHaveValue('ada@example.com')
  // Greenhouse lays the number out its own way; the digits are the profile's.
  await expect(job.locator('#phone')).toHaveValue('+1 415-555-0100')
  await expect(job.locator(`[id="${LINKEDIN}"]`)).toHaveValue(FULL_PROFILE.personal.linkedinUrl)
  await expect(chosen(job, 'candidate-location')).toHaveText('San Francisco, California, United States')
  await expect(resumeUpload(job)).toContainText('ada-resume.pdf')
  // Self-identification: gender is saved; the rest is not, which means "decline".
  await expect(chosen(job, GENDER)).toHaveText('Female')
  for (const id of [RACE, VETERAN, DISABILITY]) await expect(chosen(job, id)).toHaveText(DECLINED)

  const attention = popup.getByRole('region', { name: 'Needs your attention' })
  await expect(attention).toContainText('Why do you want to work at Discord?')
  // "...in the United States for our Company?" does not name exactly one country: never guessed.
  await expect(attention).toContainText('Are you legally authorized to work in the United States for our Company?')
  await expect(chosen(job, AUTHORIZED)).toHaveCount(0)
  await expect(question(job, WHY_DISCORD)).toHaveAttribute('data-complicate-flag', '')
  // Answers are never shown in the popup, and nothing from the profile is stored by the extension.
  await expect(popup.locator('main')).not.toContainText('Ada Lovelace')
  const stored = JSON.stringify(await serviceWorker.evaluate(async () => ({
    local: await chrome.storage.local.get(null),
    session: await chrome.storage.session.get(null),
  })))
  for (const secret of ['Lovelace', 'ada@example.com', '415', 'Female', 'female']) expect(stored).not.toContain(secret)
})

test('answers the Hispanic/Latino question only from the saved ethnicity', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openForm(context, serviceWorker, extensionId, uid, GREENHOUSE_GITLAB_URL, {
    profile: { selfId: { gender: 'female', ethnicity: 'hispanic_latino' } },
  })
  await fill(popup)
  await expect(chosen(job, 'hispanic_ethnicity')).toHaveText('Yes')
  await expect(chosen(job, 'gender')).toHaveText('Female')
  // Veteran status is not saved: declined.
  await expect(chosen(job, 'veteran_status')).toHaveText("I don't wish to answer")
})

test('leaves a dropdown and a text answer the user chose alone on Fill', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openForm(context, serviceWorker, extensionId, uid, GREENHOUSE_GITLAB_URL)
  // Real clicks and typing, before the fill.
  await job.locator('#gender').click()
  await job.getByRole('option', { name: 'Male', exact: true }).click()
  await job.locator('#first_name').fill('Augusta')

  await fill(popup)
  await expect(chosen(job, 'gender')).toHaveText('Male')
  await expect(job.locator('#first_name')).toHaveValue('Augusta')
  await expect(job.locator('#last_name')).toHaveValue('Lovelace')
  const leftAlone = popup.getByRole('region', { name: 'Left as is' })
  await expect(leftAlone).toContainText('Gender')
  await expect(leftAlone).toContainText('First Name')
})

test.describe('pressing Submit', () => {
  test('records needs_confirmation, and only this tab reaching the confirmation page marks it submitted', async ({
    context, serviceWorker, extensionId, uid,
  }) => {
    const confirmationUrl = `${GREENHOUSE_DISCORD_URL}/confirmation`
    await servePage(context, confirmationUrl, '<!doctype html><h1>Thank you for applying.</h1>')
    const { job, popup } = await openForm(context, serviceWorker, extensionId, uid, GREENHOUSE_DISCORD_URL)
    await fill(popup)
    // Let the fill's follow-up pass finish: Submit is blocked while one writes.
    await job.waitForTimeout(SETTLE_MS)

    // Required questions are still empty, so Greenhouse itself stops the submission: nothing is sent.
    await job.getByRole('button', { name: 'Submit application' }).click()
    // Sent twice: first with a cautious resume, then with the checked one (Greenhouse already holds the file).
    const attempt = await recordedAttempt(uid, DISCORD_APPLICATION_ID, (recorded) =>
      recorded.status === 'needs_confirmation' && (recorded.resume as { match?: string }).match === 'verified')
    expect(attempt.resume).toMatchObject({ variantId: 'backend', filename: 'ada-resume.pdf' })
    const application = (await listDocuments(`users/${uid}/applications`))[DISCORD_APPLICATION_ID]
    expect(application).toMatchObject({
      ats: 'greenhouse',
      companySlug: 'discord',
      jobId: '8945798002',
      jobUrl: GREENHOUSE_DISCORD_URL,
      company: 'Discord',
      role: 'Account Executive, Media & Entertainment',
    })

    // Only recognized, non-sensitive answers keep their value; self-ID keeps only answered or declined.
    const answers = attempt.answers as { label: string; state: string; value: string | null }[]
    expect(answers.find((answer) => answer.label === 'LinkedIn Profile')).toEqual({ label: 'LinkedIn Profile', state: 'answered', value: FULL_PROFILE.personal.linkedinUrl })
    expect(answers.find((answer) => answer.label.startsWith('Gender*'))).toMatchObject({ state: 'answered', value: null })
    expect(answers.find((answer) => answer.label.startsWith('Race and Ethnicity'))).toMatchObject({ state: 'declined', value: null })

    // A confirmation page for another job, even in this tab, confirms nothing.
    await servePage(context, `${GREENHOUSE_GITLAB_URL}/confirmation`, '<!doctype html><h1>Thank you for applying.</h1>')
    await job.goto(`${GREENHOUSE_GITLAB_URL}/confirmation`)
    await job.waitForTimeout(SETTLE_MS)
    await recordedAttempt(uid, DISCORD_APPLICATION_ID, (recorded) => recorded.status === 'needs_confirmation')

    // A confirmation page this tab didn't navigate to (a bookmark, another tab) confirms nothing.
    const stray = await context.newPage()
    await stray.goto(confirmationUrl)
    await stray.waitForTimeout(SETTLE_MS)
    await recordedAttempt(uid, DISCORD_APPLICATION_ID, (recorded) => recorded.status === 'needs_confirmation')
    await stray.close()

    await job.goto(confirmationUrl)
    const confirmed = await recordedAttempt(uid, DISCORD_APPLICATION_ID, (recorded) => recorded.status === 'submitted')
    expect(confirmed.confirmedBy).toBe('ats')
  })
})

test('fills a Greenhouse form embedded in a company careers page', async ({ context, serviceWorker, extensionId, uid }) => {
  await seedUser(uid)
  // Greenhouse starts its scripts from requestIdleCallback, which headless Chromium can starve indefinitely in a
  // cross-origin iframe on a busy machine (CI, parallel workers): the form then never comes alive and the test
  // would only time out. A real, visible tab gets its idle time; here the callback is run on a timer instead.
  await context.addInitScript(() => {
    if (location.hostname !== 'job-boards.greenhouse.io' || window === window.top) return
    window.requestIdleCallback = (callback) =>
      window.setTimeout(() => callback({ didTimeout: true, timeRemaining: () => 0 }), 1)
  })
  await servePage(
    context,
    'https://careers.example.test/jobs/account-executive',
    `<!doctype html><h1>Careers</h1><iframe title="Apply" src="${GREENHOUSE_EMBED_URL}" width="1000" height="4000"></iframe>`,
  )
  const page = await context.newPage()
  await page.goto('https://careers.example.test/jobs/account-executive', { waitUntil: 'networkidle' })
  const form = page.frameLocator('iframe[title="Apply"]')
  await formLive(form)
  const popup = await openPopup(context, extensionId, await formTabId(serviceWorker))
  await fill(popup)
  await expect(form.locator('#first_name')).toHaveValue('Ada')
  await expect(chosen(form, GENDER)).toHaveText('Female')
})
