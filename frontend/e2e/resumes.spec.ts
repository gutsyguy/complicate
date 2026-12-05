import { docxFile, expect, pdfFile, test } from './fixtures'

test.beforeEach(async ({ page }) => {
  await page.getByRole('link', { name: 'Resumes' }).click()
  await page.getByPlaceholder('e.g. Fullstack, Infra').fill('Fullstack')
  await page.getByRole('button', { name: 'Create' }).click()
})

test('uploads PDF versions, previews one and archives the current one', async ({ page, worker }) => {
  const card = page.getByRole('listitem', { name: 'Resume variant Fullstack' })
  const fileInput = card.locator('input[type=file]')
  const versions = card.getByRole('list', { name: 'Fullstack versions' })
  const row = (filename: string) => versions.getByRole('listitem').filter({ hasText: filename })

  await fileInput.setInputFiles(docxFile('resume.docx'))
  await expect(card.getByRole('alert')).toContainText('Only PDF files')
  expect(worker.files.size).toBe(0)

  await fileInput.setInputFiles(pdfFile('first.pdf', 'one'))
  await expect(card.getByRole('status')).toHaveText('Uploaded first.pdf.')
  await fileInput.setInputFiles(pdfFile('second.pdf', 'two'))
  await expect(card.getByRole('status')).toHaveText('Uploaded second.pdf.')
  await expect(row('second.pdf')).toContainText('Current')
  await expect(row('first.pdf')).not.toContainText('Current')

  await fileInput.setInputFiles(pdfFile('copy-of-second.pdf', 'two'))
  await expect(card.getByRole('alert')).toContainText('already uploaded')
  expect(worker.files.size).toBe(2)

  await row('first.pdf').getByRole('button', { name: 'Preview' }).click()
  await expect(page.locator('iframe[title="Preview of first.pdf"]')).toHaveAttribute('src', /^blob:/)
  // StrictMode runs the preview effect twice in dev, so count distinct files.
  expect(new Set(worker.downloads)).toEqual(new Set([worker.downloads[0]]))

  await row('second.pdf').getByRole('button', { name: 'Archive' }).click()
  await expect(row('second.pdf')).toContainText('Archived')
  await expect(row('first.pdf')).toContainText('Current')

  await card.getByRole('button', { name: 'Rename' }).click()
  await card.getByRole('textbox', { name: 'Variant name' }).fill('Full-stack')
  await card.getByRole('button', { name: 'Rename' }).click()
  await expect(card).toHaveCount(0)
  const renamed = page.getByRole('listitem', { name: 'Resume variant Full-stack' })
  await expect(renamed.getByRole('heading')).toContainText('Full-stack')

  await renamed.getByRole('button', { name: 'Make default' }).click()
  await expect(renamed.getByRole('heading')).toContainText('Default')

  // Survives a reload: versions and the default come back from Firestore.
  await page.reload()
  await expect(renamed.getByRole('listitem').filter({ hasText: 'first.pdf' })).toContainText('Current')
  await expect(renamed.getByRole('heading')).toContainText('Default')
})

test('a temporarily unavailable Worker can be retried without a duplicate', async ({ page, worker }) => {
  const card = page.getByRole('listitem', { name: 'Resume variant Fullstack' })
  worker.failNextPuts(1)

  await card.locator('input[type=file]').setInputFiles(pdfFile('resume.pdf', 'retry'))
  await expect(card.getByRole('alert')).toContainText('temporarily unavailable')
  await card.getByRole('button', { name: 'Retry' }).click()

  await expect(card.getByRole('status')).toHaveText('Uploaded resume.pdf.')
  await expect(card.getByRole('list', { name: 'Fullstack versions' }).getByRole('listitem')).toHaveCount(1)
  expect(worker.files.size).toBe(1)
})
