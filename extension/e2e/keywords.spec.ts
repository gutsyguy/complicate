// The popup's keyword check on the recorded Notion posting. Its description mentions six known keywords:
// Artificial Intelligence, TypeScript, Backend Development, Frontend Development, Developer Tools and Large
// Language Models. The fixture resumes (e2e/fixtures/resume-keywords.*) each mention a known subset, with the
// quirks real files have: a word hyphenated across lines (PDF) and a word split across runs (DOCX).
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { BrowserContext, Page, Worker } from '@playwright/test'
import { seedUser, setDocument } from './firestore'
import { expect, formTabId, NOTION_APPLICATION_URL, openPopup, serveAshbyPage, test } from './fixtures'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const KEYWORD_PDF = fixture('resume-keywords.pdf')
const KEYWORD_DOCX = fixture('resume-keywords.docx')
const DOCX_VARIANT = 'frontend'
/** The first check loads the PDF reader, which can take a moment on a busy CI machine. */
const CHECK_TIMEOUT_MS = 30_000

/** A posting's own tab: the job data is on the page, the application form is on another tab. */
const POSTING_PATH = '/e2e/keywords/posting'
const POSTING_PAGE = `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'JobPosting',
  title: 'Platform Engineer',
  description: '<p>You will write <b>TypeScript</b> and run Kubernetes.</p>',
})}</script></head><body><h1>Platform Engineer</h1><a href="application">Apply for this job</a></body></html>`

/**
 * The most recently opened tab. A page without a form is never reported by the content script, and the extension
 * may not look tabs up by URL (it has no host permission for job sites), but tab ids only ever increase.
 */
const newestTabId = (serviceWorker: Worker) =>
  serviceWorker.evaluate(async () => Math.max(...(await chrome.tabs.query({})).map((tab) => tab.id ?? -1)))

/** Adds a second resume variant ("Frontend") holding the DOCX fixture. */
async function seedDocxVariant(uid: string) {
  const createdAt = new Date('2026-01-01T00:00:00Z')
  const versionId = randomUUID()
  await setDocument(`users/${uid}/resumes/${DOCX_VARIANT}`, { name: 'Frontend', archived: false, createdAt })
  await setDocument(`users/${uid}/resumes/${DOCX_VARIANT}/versions/${versionId}`, {
    fileId: `keywords-${versionId}.docx`,
    filename: 'ada-resume.docx',
    sha256: sha256(KEYWORD_DOCX),
    size: KEYWORD_DOCX.length,
    uploadedAt: createdAt,
    archived: false,
  })
}

const listItems = (popup: Page, region: string) => popup.getByRole('region', { name: region }).getByRole('listitem')

async function openNotionPopup(context: BrowserContext, serviceWorker: Worker, extensionId: string): Promise<Page> {
  const job = await context.newPage()
  await job.goto(NOTION_APPLICATION_URL)
  const popup = await openPopup(context, extensionId, await formTabId(serviceWorker))
  await expect(popup.getByText('Application form found on jobs.ashbyhq.com.')).toBeVisible()
  return popup
}

test('compares the job description keywords with the chosen PDF and DOCX resumes', async ({ context, serviceWorker, extensionId, uid }) => {
  await seedUser(uid, { resumeFilePrefix: 'keywords-', resumeSha256: sha256(KEYWORD_PDF) })
  await seedDocxVariant(uid)
  const popup = await openNotionPopup(context, serviceWorker, extensionId)
  const check = popup.getByRole('button', { name: 'Check keywords' })

  await check.click()
  await expect(listItems(popup, 'In your resume')).toHaveText(
    ['Artificial Intelligence', 'TypeScript', 'Backend Development', 'Frontend Development'],
    { timeout: CHECK_TIMEOUT_MS },
  )
  await expect(listItems(popup, 'Not found in this resume')).toHaveText(['Developer Tools', 'Large Language Models'])

  // Choosing another resume clears the result; checking again compares that resume instead.
  await popup.getByLabel('Resume to attach').selectOption(DOCX_VARIANT)
  await expect(popup.getByRole('region', { name: 'Job keywords' })).toHaveCount(0)
  await check.click()
  await expect(listItems(popup, 'In your resume')).toHaveText(
    ['Artificial Intelligence', 'TypeScript', 'Backend Development', 'Large Language Models'],
    { timeout: CHECK_TIMEOUT_MS },
  )
  await expect(listItems(popup, 'Not found in this resume')).toHaveText(['Frontend Development', 'Developer Tools'])
})

test('an unreadable resume is reported, and profile skills count as keywords', async ({ context, serviceWorker, extensionId, uid }) => {
  // The default fixture resume (e2e/fixtures/resume.pdf) is a bare PDF stub with no pages to read.
  await seedUser(uid, { profile: { skills: ['Notion', 'Haskell'] } })
  const popup = await openNotionPopup(context, serviceWorker, extensionId)

  await popup.getByRole('button', { name: 'Check keywords' }).click()
  // "Notion" is in the posting; "Haskell" is not, so only the first is listed.
  await expect(listItems(popup, 'Keywords in this job')).toContainText(['Notion'], { timeout: CHECK_TIMEOUT_MS })
  await expect(listItems(popup, 'Keywords in this job')).toHaveCount(7)
  await expect(popup.getByRole('region', { name: 'Job keywords' })).toContainText("This resume couldn't be read.")

  // Signing out and back in starts over: no result from before is left next to the resume.
  await popup.getByRole('button', { name: 'Sign out' }).click()
  await expect(popup.getByRole('region', { name: 'Job keywords' })).toHaveCount(0)
})

test('still lists the job keywords when the resume cannot be downloaded', async ({ context, serviceWorker, extensionId, uid }) => {
  await seedUser(uid, { resumeFilePrefix: 'fail-' })
  const popup = await openNotionPopup(context, serviceWorker, extensionId)

  await popup.getByRole('button', { name: 'Check keywords' }).click()
  await expect(listItems(popup, 'Keywords in this job')).toHaveCount(6, { timeout: CHECK_TIMEOUT_MS })
  await expect(popup.getByRole('region', { name: 'Job keywords' })).toContainText('The resume could not be downloaded.')
  await expect(popup.getByRole('region', { name: 'Not found in this resume' })).toHaveCount(0)
})

test('checks keywords on a posting tab that has no application form', async ({ context, serviceWorker, extensionId, uid }) => {
  await seedUser(uid, { resumeFilePrefix: 'keywords-', resumeSha256: sha256(KEYWORD_PDF) })
  await serveAshbyPage(context, POSTING_PATH, POSTING_PAGE)
  const job = await context.newPage()
  await job.goto(`https://jobs.ashbyhq.com${POSTING_PATH}`)
  const popup = await openPopup(context, extensionId, await newestTabId(serviceWorker))
  await expect(popup.getByText('Open an application form on Ashby, Greenhouse or Lever to fill it.')).toBeVisible()

  await popup.getByRole('button', { name: 'Check keywords' }).click()
  await expect(listItems(popup, 'In your resume')).toHaveText(['TypeScript'], { timeout: CHECK_TIMEOUT_MS })
  await expect(listItems(popup, 'Not found in this resume')).toHaveText(['Kubernetes'])
})

test('says so when the tab is not a job page', async ({ context, serviceWorker, extensionId, uid }) => {
  await seedUser(uid)
  const blank = await context.newPage()
  await blank.goto('about:blank')
  const popup = await openPopup(context, extensionId, await newestTabId(serviceWorker))

  await popup.getByRole('button', { name: 'Check keywords' }).click()
  await expect(popup.getByRole('alert')).toHaveText('Open a job posting on Ashby, Greenhouse or Lever to check its keywords. If one is open, reload it.')
})
