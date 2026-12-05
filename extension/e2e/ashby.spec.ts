import { listDocuments, seedUser } from './firestore'
import { expect, formTabId, NOTION_APPLICATION_URL, openPopup, question, test } from './fixtures'

const SPONSORSHIP = '790b5934-74f5-46f5-897a-675b7f37f2f3'
const ANCHOR_DAYS = 'e01a85db-feaa-42b3-a9ad-69b1dcbbab3f'
const PRONOUNS = 'b0a5aba8-dbb7-41a9-b548-f72cc3e48956'
const LINKEDIN = 'dbb7e595-3d7b-4a1f-b0b6-76497b74b4cb'
const PHONE = '8039f8aa-c269-467e-bdea-dec068474224'

test('fills the recorded Notion form: every required question is answered or highlighted, and nothing is submitted', async ({
  context, serviceWorker, extensionId, uid,
}) => {
  await seedUser(uid)
  const job = await context.newPage()
  await job.goto(NOTION_APPLICATION_URL)
  await expect(job.getByText('Submit Application')).toBeVisible()

  const popup = await openPopup(context, extensionId, await formTabId(serviceWorker))
  await expect(popup.getByText('Application form found on jobs.ashbyhq.com.')).toBeVisible()
  await expect(popup.getByLabel('Resume to attach')).toHaveValue('backend')
  await popup.getByRole('button', { name: 'Fill' }).click()

  const attention = popup.getByRole('region', { name: 'Needs your attention' })
  const filled = popup.getByRole('region', { name: 'Filled' })
  await expect(filled).toBeVisible({ timeout: 30_000 })

  // Contact details, links and location.
  await expect(job.locator('#_systemfield_name')).toHaveValue('Ada Lovelace')
  await expect(job.locator('#_systemfield_email')).toHaveValue('ada@example.com')
  await expect(question(job, PHONE).locator('input')).toHaveValue('+1 415 555 0100')
  await expect(question(job, LINKEDIN).locator('input')).toHaveValue('https://www.linkedin.com/in/ada')
  await expect(question(job, '_systemfield_location').locator('input[role=combobox]')).toHaveValue('San Francisco, California, United States')
  // Resume attached, as Ashby shows it.
  await expect(question(job, '_systemfield_resume')).toContainText('ada-resume.pdf')
  // Legal: the question names the company, so the job's own country (United States) is used.
  await expect(question(job, SPONSORSHIP).getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true')
  // Preferences and self-identification (race is not saved, so it is declined).
  await expect(question(job, PRONOUNS).getByLabel('She/Her')).toBeChecked()
  await expect(question(job, '_systemfield_eeoc_gender').getByLabel('Female')).toBeChecked()
  await expect(question(job, '_systemfield_eeoc_race').getByLabel('Decline to self-identify')).toBeChecked()
  await expect(question(job, '_systemfield_eeoc_veteran_status').getByLabel('I decline to self-identify for protected veteran status')).toBeChecked()

  // The office-days question is unknown and required: left empty and highlighted.
  await expect(attention).toContainText('We work from our offices')
  await expect(question(job, ANCHOR_DAYS)).toHaveAttribute('data-complicate-flag', '')
  await expect(question(job, ANCHOR_DAYS).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'false')
  // "How did you hear" is optional and multi-select: left alone, not highlighted.
  await expect(popup.getByRole('region', { name: 'Left as is' })).toContainText('How did you hear about this opportunity')
  // Every required question is either filled or listed for attention.
  for (const label of ['Full Name', 'Email', 'Phone', 'Location', 'Resume', 'LinkedIn Profile', 'Will you now or in the future require Notion']) {
    await expect(filled).toContainText(label)
  }
  await expect(attention.getByRole('listitem')).toHaveCount(1)
  // Answers are never shown in the popup, only question labels.
  await expect(popup.locator('main')).not.toContainText('Ada Lovelace')
  // Nothing from the profile is stored by the extension: only the resume choice and form frame ids.
  const stored = JSON.stringify(await serviceWorker.evaluate(async () => ({
    local: await chrome.storage.local.get(null),
    session: await chrome.storage.session.get(null),
  })))
  for (const secret of ['Ada', 'Lovelace', 'ada@example.com', '415 555', 'female', 'She/Her', 'authorized', 'sponsorship']) {
    expect(stored).not.toContain(secret)
  }
})

test.describe('pressing Submit on the recorded form', () => {
  // The submit request is still blocked (nothing leaves the test); it is only allowed to be attempted.
  test.use({ allowedMutations: ['ApiSubmitSingleApplicationFormAction'] })

  test('records the application as needing confirmation, never as submitted', async ({ context, serviceWorker, extensionId, uid }) => {
    await seedUser(uid)
    const job = await context.newPage()
    await job.goto(NOTION_APPLICATION_URL)
    const popup = await openPopup(context, extensionId, await formTabId(serviceWorker))
    await popup.getByRole('button', { name: 'Fill' }).click()
    await expect(popup.getByRole('region', { name: 'Filled' })).toBeVisible({ timeout: 30_000 })
    // Let the fill's follow-up passes finish: Submit is blocked while one writes.
    await job.waitForTimeout(2_000)

    await job.getByRole('button', { name: 'Submit Application' }).click()
    let attempts: Record<string, Record<string, unknown>> = {}
    await expect
      .poll(async () => {
        const applications = await listDocuments(`users/${uid}/applications`)
        const [id] = Object.keys(applications)
        attempts = id ? await listDocuments(`users/${uid}/applications/${id}/attempts`) : {}
        return Object.keys(attempts).length
      }, { timeout: 15_000 })
      .toBe(1)
    const applications = await listDocuments(`users/${uid}/applications`)
    expect(Object.keys(applications)[0]).toBe('ashby_notion_1fc309c8-da20-4ff2-84c7-8b863ece2b0a')
    expect(Object.values(applications)[0]).toMatchObject({ company: 'Notion', companySlug: 'notion' })
    // Ashby never confirmed it (the request was blocked), so it is not recorded as submitted.
    await job.waitForTimeout(2_000)
    const [attempt] = Object.values(await listDocuments(`users/${uid}/applications/${Object.keys(applications)[0]}/attempts`))
    expect(attempt).toMatchObject({ status: 'needs_confirmation', confirmedBy: null })
    expect(attempt.resume).toMatchObject({ match: 'verified', variantId: 'backend' })
  })
})
