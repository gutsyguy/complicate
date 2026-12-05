import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { type BrowserContext, chromium, expect, type Page, test as base, type Worker } from '@playwright/test'
import { seedUser, type SeedOptions } from './firestore'

const EXTENSION_DIR = resolve(import.meta.dirname, '../dist-e2e')
export const NOTION_APPLICATION_URL = 'https://jobs.ashbyhq.com/notion/1fc309c8-da20-4ff2-84c7-8b863ece2b0a/application'
const NOTION_HAR = resolve(import.meta.dirname, 'fixtures/ashby-notion.har.zip')
const EDGE_FORM = readFileSync(resolve(import.meta.dirname, 'fixtures/edge-form.html'), 'utf8')
const EDGE_FORM_PATH = '/e2e/edge-cases/application'
const GEO_RESPONSE = readFileSync(resolve(import.meta.dirname, 'fixtures/ashby-geo-san-francisco.json'), 'utf8')
const GRAPHQL_PATH = '/api/non-user-graphql'
/** Mutations Ashby makes while a form is filled in (draft saving, file upload); anything else is a failure. */
const EXPECTED_MUTATIONS = new Set(['ApiSetFormValue', 'ApiCreateFileUploadHandle'])

export interface Ashby {
  /** Every non-GET request the page tried to send, by GraphQL operation name (or URL). All are blocked. */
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
  // Automatic: nothing reaches the internet in any test. Ashby pages come from the recording or from test HTML,
  // every mutation is blocked and logged, and the test fails if any of them looks like a submission.
  ashby: [async ({ context, allowedMutations }, provide) => {
    const ashby: Ashby = { mutations: [] }
    await context.route(/^https:\/\//, (route) => route.abort())
    await context.routeFromHAR(NOTION_HAR, { url: /^https:\/\//, notFound: 'fallback' })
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
  await context.route(`https://jobs.ashbyhq.com${path}`, (route) => route.fulfill({ contentType: 'text/html', body: html }))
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
