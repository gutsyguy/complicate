import type { Page } from '@playwright/test'
import { FULL_PROFILE } from './firestore'
import { expect, openEdgeForm, question, test } from './fixtures'

async function fill(popup: Page) {
  await popup.getByRole('button', { name: 'Fill' }).click()
  await expect(popup.getByRole('button', { name: 'Fill' })).toBeEnabled()
}

const attention = (popup: Page) => popup.getByRole('region', { name: 'Needs your attention' })

test('answers only what it is sure of, fills questions that appear later, and never submits', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await fill(popup)

  await expect(job.locator('#_systemfield_name')).toHaveValue('Ada Lovelace')
  await expect(question(job, 'authorized').getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true')
  // Answering "authorized" revealed a new question, which the watcher filled.
  await expect(job.locator('#conditional')).toHaveValue(FULL_PROFILE.personal.linkedinUrl)
  // Race is not saved, so it is declined.
  await expect(question(job, '_systemfield_eeoc_race').getByLabel('Decline to self-identify')).toBeChecked()
  // Honeypots are never filled: an off-page question, and a visible question with a hidden input.
  await expect(job.locator('#honeypot')).toHaveValue('')
  await expect(job.locator('#hidden-input')).toHaveValue('')

  // Ambiguous legal questions are left empty and highlighted, each with its reason.
  const flagged = attention(popup)
  // Negated wording matches no known question, so it is treated as unknown.
  await expect(flagged).toContainText('Are you not legally authorized to work in the United States?')
  await expect(flagged).toContainText('Not a question the extension knows how to answer.')
  await expect(flagged).toContainText('Are you legally authorized to work in the United States or Canada?')
  await expect(flagged).toContainText('This question does not name exactly one country.')
  await expect(flagged).toContainText('Are you legally authorized to work in Germany?')
  await expect(flagged).toContainText('Add Germany in Eligibility to answer this.')
  for (const key of ['negated', 'two-countries', 'germany']) {
    await expect(question(job, key)).toHaveAttribute('data-complicate-flag', '')
    await expect(question(job, key).locator('[aria-pressed="true"]')).toHaveCount(0)
  }
  await expect(job).not.toHaveTitle('SUBMITTED')
})

test("never overwrites the user's own answers, even when they clear a field", async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid)
  await job.locator('#_systemfield_name').fill('Ada L.')
  // Only clicking into a field (to read it) does not make it the user's.
  await job.locator('#_systemfield_email').click()
  await fill(popup)
  await expect(job.locator('#_systemfield_name')).toHaveValue('Ada L.')
  await expect(job.locator('#_systemfield_email')).toHaveValue('ada@example.com')

  // The user clears the filled email, then clicks Fill again: it stays as the user left it.
  await job.locator('#_systemfield_email').fill('')
  await fill(popup)
  await expect(job.locator('#_systemfield_email')).toHaveValue('')
  await expect(popup.getByRole('region', { name: 'Left as is' })).toContainText('You edited this, so it was left alone.')
})

test('a failed resume download is flagged, and Retry attaches it', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid, { resumeFilePrefix: 'flaky-' })
  await fill(popup)
  await expect(attention(popup)).toContainText('The resume could not be downloaded.')
  await expect(question(job, '_systemfield_resume')).toHaveAttribute('data-complicate-flag', '')
  // Everything else was still filled.
  await expect(job.locator('#_systemfield_name')).toHaveValue('Ada Lovelace')

  await popup.getByRole('button', { name: 'Retry attaching resume' }).click()
  await expect(question(job, '_systemfield_resume')).toContainText('ada-resume.pdf')
  await expect(popup.getByRole('region', { name: 'Filled' })).toContainText('Resume')
  await expect(question(job, '_systemfield_resume')).not.toHaveAttribute('data-complicate-flag')
})

test('a resume that does not match its stored hash is never attached', async ({ context, serviceWorker, extensionId, uid }) => {
  const { job, popup } = await openEdgeForm(context, serviceWorker, extensionId, uid, { resumeSha256: 'f'.repeat(64) })
  await fill(popup)
  await expect(attention(popup)).toContainText('did not match the stored file')
  await expect(question(job, '_systemfield_resume')).toContainText('Upload File')
  expect(await job.locator('#_systemfield_resume').evaluate((input: HTMLInputElement) => input.files?.length ?? 0)).toBe(0)
})

test('a resume with no file to send is shown as unusable, and the field is flagged', async ({ context, serviceWorker, extensionId, uid }) => {
  const { popup } = await openEdgeForm(context, serviceWorker, extensionId, uid, { resumeFilePrefix: null })
  await expect(popup.getByRole('option', { name: 'Backend (no file)' })).toBeDisabled()
  await fill(popup)
  await expect(attention(popup)).toContainText('No resume chosen. Add one in your profile.')
})
