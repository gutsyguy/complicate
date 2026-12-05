// Records a live Ashby application page for the e2e tests (run by hand: `node scripts/record-ashby.mjs`;
// needs the `zip` and `unzip` commands). Read-only: only page loads and read queries reach Ashby, every
// mutation is aborted, and Submit is never touched. The saved file keeps only Ashby's own hosts and has all
// cookies removed. Re-record when the saved page no longer matches Ashby's markup.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

export const NOTION_APPLICATION_URL = 'https://jobs.ashbyhq.com/notion/1fc309c8-da20-4ff2-84c7-8b863ece2b0a/application'
const FIXTURES = new URL('../e2e/fixtures/', import.meta.url)
const READ_OPERATIONS = new Set(['ApiJobPosting', 'ApiOrganizationFromHostedJobsPageName', 'ApiAutocompleteGeoLocation'])
const LOCATION_QUERY = 'San Francisco'
const KEPT_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(ashbyhq|ashbyprd)\.com\//
const SESSION_HEADERS = new Set(['cookie', 'set-cookie'])
const HAR_NAME = 'ashby-notion.har.zip'

/** Drops third-party entries and every cookie header (session and tracking tokens) from the recording. */
function scrubHar(zipPath) {
  const work = mkdtempSync(join(tmpdir(), 'ashby-har-'))
  try {
    execFileSync('unzip', ['-q', zipPath, '-d', work])
    const harPath = join(work, 'har.har')
    const har = JSON.parse(readFileSync(harPath, 'utf8'))
    har.log.entries = har.log.entries.filter((entry) => KEPT_HOSTS.test(entry.request.url))
    for (const entry of har.log.entries) {
      for (const part of [entry.request, entry.response]) {
        part.headers = part.headers.filter((header) => !SESSION_HEADERS.has(header.name.toLowerCase()))
        part.cookies = []
      }
    }
    writeFileSync(harPath, JSON.stringify(har))
    rmSync(zipPath)
    execFileSync('zip', ['-q', '-j', '-r', zipPath, work])
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

mkdirSync(FIXTURES, { recursive: true })
const browser = await chromium.launch()
const context = await browser.newContext({ serviceWorkers: 'block' })
const harPath = new URL(HAR_NAME, FIXTURES).pathname
await context.routeFromHAR(harPath, {
  url: /^https:\/\//,
  update: true,
  updateMode: 'minimal',
  updateContent: 'embed',
})
let geoResponse = null
// Registered after the HAR route, so it runs first.
await context.route(/^https:\/\//, async (route) => {
  const request = route.request()
  const operation = new URL(request.url()).searchParams.get('op')
  if (request.method() === 'GET' || READ_OPERATIONS.has(operation)) {
    if (operation === 'ApiAutocompleteGeoLocation') {
      const response = await route.fetch()
      geoResponse = await response.json()
      return route.fulfill({ response })
    }
    return route.fallback()
  }
  console.log(`aborted ${request.method()} ${operation ?? request.url()}`)
  return route.abort()
})
const page = await context.newPage()
await page.goto(NOTION_APPLICATION_URL, { waitUntil: 'networkidle' })
// Trigger one location lookup so the tests can answer it (the request body carries a session token).
await page.locator('label[for="_systemfield_location"]').locator('..').locator('input[role=combobox]').fill(LOCATION_QUERY)
await page.waitForResponse((response) => response.url().includes('op=ApiAutocompleteGeoLocation'))
await page.keyboard.press('Escape')
await context.close()
await browser.close()
scrubHar(harPath)
writeFileSync(new URL('ashby-geo-san-francisco.json', FIXTURES), JSON.stringify(geoResponse, null, 2) + '\n')
console.log('Recorded e2e/fixtures/ashby-notion.har.zip and e2e/fixtures/ashby-geo-san-francisco.json')
