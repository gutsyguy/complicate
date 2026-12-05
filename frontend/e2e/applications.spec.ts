import { createHash, randomUUID } from 'node:crypto'
import { expect, pdfFile, test } from './fixtures'
import { setDocument } from './firestore'

const RESUME = pdfFile('ada-resume.pdf', 'applications')
const RESUME_SHA256 = createHash('sha256').update(RESUME.buffer).digest('hex')
const CLICKED = new Date('2026-03-02T10:00:00Z')

interface SeedOptions {
  slug: string
  company: string
  role: string
  status: 'needs_confirmation' | 'submitted'
  resume: Record<string, string>
}

/** One application with one attempt, as the extension writes them. Returns the attempt id. */
async function seedApplication(uid: string, { slug, company, role, status, resume }: SeedOptions) {
  const attemptId = randomUUID()
  const applicationId = `ashby_${slug}_job-1`
  await setDocument(`users/${uid}/applications/${applicationId}`, {
    ats: 'ashby',
    companySlug: slug,
    jobId: 'job-1',
    company,
    role,
    jobUrl: `https://jobs.ashbyhq.com/${slug}/job-1`,
    description: `About ${company}\n\nYou will build things.`,
    latest: { attemptId, status, clickedAt: CLICKED },
  })
  await setDocument(`users/${uid}/applications/${applicationId}/attempts/${attemptId}`, {
    status,
    confirmedBy: status === 'submitted' ? 'ats' : null,
    clickedAt: CLICKED,
    resume,
    answers: [
      { label: 'Full Name', state: 'answered', value: 'Ada Lovelace' },
      { label: 'Gender', state: 'declined', value: null },
      { label: 'Why us?', state: 'answered', value: null },
    ],
  })
}

/** An archived stored version: previews of what was sent must still work after archiving. */
async function seedArchivedVersion(uid: string): Promise<Record<string, string>> {
  const versionId = randomUUID()
  const fileId = `${versionId}.pdf`
  await setDocument(`users/${uid}/resumes/backend`, { name: 'Backend', archived: false, createdAt: CLICKED })
  await setDocument(`users/${uid}/resumes/backend/versions/${versionId}`, {
    fileId,
    filename: RESUME.name,
    sha256: RESUME_SHA256,
    size: RESUME.buffer.length,
    uploadedAt: CLICKED,
    archived: true,
  })
  return { match: 'verified', variantId: 'backend', versionId, fileId, filename: RESUME.name, sha256: RESUME_SHA256 }
}

const card = (page: import('@playwright/test').Page, role: string) => page.getByRole('article', { name: new RegExp(`^${role} at`) })

test('lists, filters and shows applications, previewing the exact resume only on request', async ({ page, worker, uid }) => {
  const resume = await seedArchivedVersion(uid)
  worker.files.set(resume.fileId, RESUME.buffer)
  await seedApplication(uid, { slug: 'notion', company: 'Notion', role: 'Software Engineer', status: 'needs_confirmation', resume })
  await seedApplication(uid, { slug: 'acme', company: 'Acme', role: 'Data Engineer', status: 'submitted', resume: { match: 'unknown', filename: 'other.pdf' } })

  await page.getByRole('link', { name: 'Applications' }).click()
  await expect(card(page, 'Software Engineer')).toBeVisible()
  await expect(card(page, 'Data Engineer')).toBeVisible()

  await page.getByLabel('Status').selectOption('submitted')
  await expect(card(page, 'Software Engineer')).toHaveCount(0)
  await page.getByLabel('Status').selectOption('all')
  await page.getByLabel('Search').fill('notion')
  await expect(card(page, 'Data Engineer')).toHaveCount(0)

  const notion = card(page, 'Software Engineer')
  await notion.getByRole('button', { name: 'Details' }).click()
  await notion.getByText('Job description').click()
  await expect(notion).toContainText('You will build things.')
  await expect(notion).toContainText('Ada Lovelace')
  await expect(notion).toContainText('Declined')
  await expect(notion.getByRole('button', { name: /download/i })).toHaveCount(0)
  // Nothing is fetched until the user asks for the preview.
  expect(worker.downloads).toEqual([])

  await notion.getByRole('button', { name: 'Preview resume' }).click()
  await expect(notion.locator(`iframe[title="Preview of ${RESUME.name}"]`)).toHaveAttribute('src', /^blob:/)
  expect(new Set(worker.downloads)).toEqual(new Set([resume.fileId]))
  await notion.getByRole('button', { name: 'Hide preview' }).click()
  await expect(notion.locator('iframe')).toHaveCount(0)

  await notion.getByRole('button', { name: 'Mark submitted' }).click()
  await expect(notion.getByRole('button', { name: 'Mark submitted' })).toHaveCount(0)
  await expect(notion.getByRole('region', { name: 'Attempt 1' })).toContainText('Submitted')

  await page.getByLabel('Search').fill('')
  await card(page, 'Data Engineer').getByRole('button', { name: 'Details' }).click()
  await expect(card(page, 'Data Engineer')).toContainText("A file Complicate didn't attach was sent (other.pdf)")
})

test('a stored file that no longer matches the hash sent is not shown', async ({ page, worker, uid }) => {
  const resume = await seedArchivedVersion(uid)
  worker.files.set(resume.fileId, pdfFile('changed.pdf', 'different bytes').buffer)
  await seedApplication(uid, { slug: 'notion', company: 'Notion', role: 'Software Engineer', status: 'submitted', resume })

  await page.getByRole('link', { name: 'Applications' }).click()
  const notion = card(page, 'Software Engineer')
  await notion.getByRole('button', { name: 'Details' }).click()
  await notion.getByRole('button', { name: 'Preview resume' }).click()
  await expect(notion.getByRole('alert')).toContainText('does not match')
  await expect(notion.locator('iframe')).toHaveCount(0)
})

test('a missing file can be retried once it is back', async ({ page, worker, uid }) => {
  const resume = await seedArchivedVersion(uid)
  await seedApplication(uid, { slug: 'notion', company: 'Notion', role: 'Software Engineer', status: 'submitted', resume })

  await page.getByRole('link', { name: 'Applications' }).click()
  const notion = card(page, 'Software Engineer')
  await notion.getByRole('button', { name: 'Details' }).click()
  await notion.getByRole('button', { name: 'Preview resume' }).click()
  await expect(notion.getByRole('alert')).toContainText('not found')

  worker.files.set(resume.fileId, RESUME.buffer)
  await notion.getByRole('button', { name: 'Retry' }).click()
  await expect(notion.locator(`iframe[title="Preview of ${RESUME.name}"]`)).toHaveAttribute('src', /^blob:/)
})

test('an unconfirmed application can be marked not submitted, after which it is final', async ({ page, uid }) => {
  await seedApplication(uid, { slug: 'notion', company: 'Notion', role: 'Software Engineer', status: 'needs_confirmation', resume: { match: 'none' } })
  await page.getByRole('link', { name: 'Applications' }).click()
  const notion = card(page, 'Software Engineer')
  await notion.getByRole('button', { name: 'Details' }).click()
  await expect(notion).toContainText('No resume was attached.')

  await notion.getByRole('button', { name: 'Mark not submitted' }).click()
  // The list's status follows the latest attempt, and a resolved attempt offers no more choices.
  await expect(notion.locator('.chip').first()).toHaveText('Not submitted')
  await expect(notion.getByRole('region', { name: 'Attempt 1' })).toContainText('Not submitted')
  await expect(notion.getByRole('button', { name: /^Mark / })).toHaveCount(0)
  await page.getByLabel('Status').selectOption('not_submitted')
  await expect(notion).toBeVisible()
})
