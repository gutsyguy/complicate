import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { type BrowserContext, chromium, expect, type Page, test as base, type Worker } from '@playwright/test'
import { seedUser, type SeedOptions } from './firestore'
import { S3_UPLOAD_PATH, WORKER_STUB_PORT } from './worker-stub'

const EXTENSION_DIR = resolve(import.meta.dirname, '../dist-e2e')
export const NOTION_APPLICATION_URL = 'https://jobs.ashbyhq.com/notion/1fc309c8-da20-4ff2-84c7-8b863ece2b0a/application'
const NOTION_HAR = resolve(import.meta.dirname, 'fixtures/ashby-notion.har.zip')
const EDGE_FORM = readFileSync(resolve(import.meta.dirname, 'fixtures/edge-form.html'), 'utf8')
const EDGE_FORM_PATH = '/e2e/edge-cases/application'
const GEO_RESPONSE = readFileSync(resolve(import.meta.dirname, 'fixtures/ashby-geo-san-francisco.json'), 'utf8')
const GRAPHQL_PATH = '/api/non-user-graphql'
/** Recorded Greenhouse and Lever pages (scripts/record-ats.mjs). */
const GREENHOUSE_HAR = resolve(import.meta.dirname, 'fixtures/greenhouse.har.zip')
const LEVER_HAR = resolve(import.meta.dirname, 'fixtures/lever.har.zip')
export const GREENHOUSE_DISCORD_URL = 'https://job-boards.greenhouse.io/discord/jobs/8945798002'
export const GREENHOUSE_GITLAB_URL = 'https://job-boards.greenhouse.io/gitlab/jobs/8771512002'
export const GREENHOUSE_EMBED_URL = 'https://job-boards.greenhouse.io/embed/job_app?for=discord&token=8945798002'
export const LEVER_APPLY_URL = 'https://jobs.lever.co/spotify/a7434f24-4a92-4771-9a5e-82d3f73da02f/apply'
export const LEVER_POSTING_URL = 'https://jobs.lever.co/spotify/a7434f24-4a92-4771-9a5e-82d3f73da02f'
const GREENHOUSE_OR_LEVER = /^https:\/\/([a-z0-9-]+\.)*(greenhouse\.io|lever\.co)\//
const PRESIGNED_FIELDS_PATH = '/uncacheable_attributes/presigned_fields'
const CLOUDFLARE_CHECK_PATH = '/cdn-cgi/'
/** Greenhouse's upload target, pointed at the local stub so a resume upload never reaches Greenhouse's bucket. */
const LOCAL_UPLOAD_TARGET = JSON.stringify({
  url: `http://localhost:${WORKER_STUB_PORT}${S3_UPLOAD_PATH}`,
  resume: { fields: {}, key: 'resumes/{timestamp}-{unique_id}' },
  cover_letter: { fields: {}, key: 'cover-letters/{timestamp}-{unique_id}' },
})
/**
 * Writes the job sites make while a form is filled in (Ashby's draft saving and file upload, Lever reading the
 * resume, Cloudflare's bot check on Lever); anything else is a failure. Greenhouse and Lever requests are named `METHOD host/path`.
 */
const EXPECTED_MUTATIONS = new Set([
  'ApiSetFormValue',
  'ApiCreateFileUploadHandle',
  'POST jobs.lever.co/parseResume',
  'POST jobs.lever.co/cdn-cgi/',
])

export interface Ashby {
  /**
   * Every non-GET request a job site's page tried to send: Ashby's by GraphQL operation name (or URL path),
   * Greenhouse's and Lever's as `METHOD host/path`. All are blocked.
   */
  mutations: string[]
}

interface Fixtures {
  /** Extra operations this test may attempt (still blocked), e.g. the submit when a test presses Submit. */
  allowedMutations: string[]
  serviceWorker: Worker
  extensionId: string
  uid: string
  ashby: Ashby
}

export const test = base.extend<Fixtures>({
  allowedMutations: [[], { option: true }],
  // Extensions need a persistent context; each test gets a fresh profile, extension and signed-out session.
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, provide) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
        // The job tab stays in the background while the popup runs in its own tab; keep its timers on time.
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        // Greenhouse's resume upload is sent to the local stub (LOCAL_UPLOAD_TARGET); Chrome would otherwise ask
        // for permission before a public page may reach localhost.
        '--disable-features=LocalNetworkAccessChecks',
      ],
    })
    await provide(context)
    await context.close()
  },
  serviceWorker: async ({ context }, provide) => {
    const [existing] = context.serviceWorkers()
    await provide(existing ?? (await context.waitForEvent('serviceworker')))
  },
  extensionId: async ({ serviceWorker }, provide) => {
    await provide(new URL(serviceWorker.url()).host)
  },
  // Signed in through the Auth emulator as a fresh Google user, so tests never share data.
  uid: async ({ serviceWorker }, provide, testInfo) => {
    const email = `${testInfo.testId}-${Date.now()}@example.com`.toLowerCase()
    const uid = await serviceWorker.evaluate(
      (address) => (globalThis as unknown as { e2eSignIn: (email: string) => Promise<string> }).e2eSignIn(address),
      email,
    )
    await provide(uid)
  },
  // Automatic: nothing reaches the internet in any test. Job-site pages come from the recordings or from test
  // HTML, every mutation is blocked and logged, and the test fails if any of them looks like a submission.
  ashby: [async ({ context, allowedMutations }, provide) => {
    const ashby: Ashby = { mutations: [] }
    await context.route(/^https:\/\//, (route) => route.abort())
    for (const har of [NOTION_HAR, GREENHOUSE_HAR, LEVER_HAR]) {
      await context.routeFromHAR(har, { url: /^https:\/\//, notFound: 'fallback' })
    }
    await context.route(GREENHOUSE_OR_LEVER, (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.pathname === PRESIGNED_FIELDS_PATH) {
        return route.fulfill({ contentType: 'application/json', body: LOCAL_UPLOAD_TARGET })
      }
      if (request.method() === 'GET') return route.fallback()
      // Cloudflare's bot check posts to a per-visit path; it is named by its prefix.
      const path = url.pathname.startsWith(CLOUDFLARE_CHECK_PATH) ? CLOUDFLARE_CHECK_PATH : url.pathname
      ashby.mutations.push(`${request.method()} ${url.host}${path}`)
      return route.abort()
    })
    await context.route(/^https:\/\/jobs\.ashbyhq\.com\//, (route) => {
      const request = route.request()
      if (request.method() === 'GET') return route.fallback()
      const url = new URL(request.url())
      const operation = url.pathname === GRAPHQL_PATH ? (url.searchParams.get('op') ?? '') : url.pathname
      if (operation === 'ApiAutocompleteGeoLocation') {
        return route.fulfill({ contentType: 'application/json', body: GEO_RESPONSE })
      }
      if (operation === 'ApiJobPosting' || operation === 'ApiOrganizationFromHostedJobsPageName') return route.fallback()
      ashby.mutations.push(operation)
      return route.abort()
    })
    await provide(ashby)
    const allowed = new Set([...EXPECTED_MUTATIONS, ...allowedMutations])
    expect(ashby.mutations.filter((operation) => !allowed.has(operation)), 'unexpected requests (a submit?)').toEqual([])
  }, { auto: true }],
})

export { expect }

/** Serves `html` at an Ashby URL, so the extension treats it as an Ashby page. */
export async function serveAshbyPage(context: BrowserContext, path: string, html: string) {
  await servePage(context, `https://jobs.ashbyhq.com${path}`, html)
}

/** Serves `html` at `url` (any https URL: a job site's confirmation page, or a company page with an embed). */
export async function servePage(context: BrowserContext, url: string, html: string) {
  await context.route(url, (route) => route.fulfill({ contentType: 'text/html', body: html }))
}

/** The id of the tab whose content script reported a form (the service worker records it). */
export async function formTabId(serviceWorker: Worker): Promise<number> {
  let tabId: number | undefined
  await expect
    .poll(async () => {
      const stored: Record<string, object> = await serviceWorker.evaluate(() => chrome.storage.session.get(null))
      const key = Object.keys(stored).find((name) => name.startsWith('frames:') && Object.keys(stored[name]).length > 0)
      tabId = key ? Number(key.slice('frames:'.length)) : undefined
      return tabId
    }, { message: 'the content script never reported the form' })
    .toBeDefined()
  return tabId!
}

/** Opens the popup in a tab of its own, pointed at the job tab (e2e builds accept ?tabId=). */
export async function openPopup(context: BrowserContext, extensionId: string, tabId: number): Promise<Page> {
  const popup = await context.newPage()
  await popup.goto(`chrome-extension://${extensionId}/popup/index.html?tabId=${tabId}`)
  return popup
}

/** Seeds the user, opens the hand-written edge-case form (e2e/fixtures/edge-form.html), and the popup for it. */
export async function openEdgeForm(context: BrowserContext, serviceWorker: Worker, extensionId: string, uid: string, seed: SeedOptions = {}) {
  await seedUser(uid, seed)
  await serveAshbyPage(context, EDGE_FORM_PATH, EDGE_FORM)
  const job = await context.newPage()
  await job.goto(`https://jobs.ashbyhq.com${EDGE_FORM_PATH}`)
  const popup = await openPopup(context, extensionId, await formTabId(serviceWorker))
  return { job, popup }
}

/** The question container of a label's `for` id. */
export function question(page: Page, key: string) {
  return page.locator(`.ashby-application-form-question-title[for="${key}"]`).locator('xpath=..')
}
