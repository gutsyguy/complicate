// Records live Greenhouse or Lever pages for the e2e tests (run by hand: `node scripts/record-ats.mjs greenhouse`
// or `... lever`; needs the `zip` and `unzip` commands). Read-only, like record-ashby.mjs: a fresh signed-out
// browser, only GET requests reach the site, every other request is aborted and logged, and Submit is never
// touched. The only input is typing a city into the location field, so its suggestions are recorded too. The saved
// file keeps only the site's own hosts, with cookies and per-visit page tokens removed (scripts/har.mjs).
// Re-record when the saved pages no longer match the site's markup; check the e2e specs' field ids afterwards.
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { scrubHar } from './har.mjs'

const FIXTURES = new URL('../e2e/fixtures/', import.meta.url)
const LOCATION_QUERY = 'San Francisco'
const SUGGESTIONS_WAIT_MS = 5_000

const SITES = {
  greenhouse: {
    harName: 'greenhouse.har.zip',
    keptHosts: /^https:\/\/([a-z0-9-]+\.)*greenhouse\.io\//,
    // The e2e tests send resume uploads to a local stub instead of Greenhouse's bucket, which the page's CSP
    // would refuse. The extension's own scripts are not bound by the page's CSP, so nothing under test changes.
    droppedResponseHeaders: ['content-security-policy'],
    pages: [
      // Location, yes/no dropdowns and Greenhouse's "demographic questions".
      { url: 'https://job-boards.greenhouse.io/discord/jobs/8945798002', location: '#candidate-location' },
      // The classic EEOC block, with its separate Hispanic/Latino question.
      { url: 'https://job-boards.greenhouse.io/gitlab/jobs/8771512002' },
      // What a company career page's iframe loads.
      { url: 'https://job-boards.greenhouse.io/embed/job_app?for=discord&token=8945798002' },
    ],
  },
  lever: {
    harName: 'lever.har.zip',
    keptHosts: /^https:\/\/(jobs|cdn)\.lever\.co\//,
    pages: [
      { url: 'https://jobs.lever.co/spotify/a7434f24-4a92-4771-9a5e-82d3f73da02f/apply', location: '#location-input' },
      // The posting tab: the job description, and no form.
      { url: 'https://jobs.lever.co/spotify/a7434f24-4a92-4771-9a5e-82d3f73da02f' },
    ],
  },
}

const site = SITES[process.argv[2]]
if (!site) {
  console.error(`Usage: node scripts/record-ats.mjs <${Object.keys(SITES).join('|')}>`)
  process.exit(1)
}
mkdirSync(FIXTURES, { recursive: true })
const harPath = new URL(site.harName, FIXTURES).pathname
const browser = await chromium.launch()
const context = await browser.newContext({ serviceWorkers: 'block' })
await context.routeFromHAR(harPath, { url: /^https:\/\//, update: true, updateMode: 'minimal', updateContent: 'embed' })
// Registered after the HAR route, so it runs first.
await context.route(/^https:\/\//, (route) => {
  const request = route.request()
  if (request.method() === 'GET') return route.fallback()
  console.log(`aborted ${request.method()} ${new URL(request.url()).origin}`)
  return route.abort()
})
const page = await context.newPage()
for (const { url, location } of site.pages) {
  await page.goto(url, { waitUntil: 'networkidle' })
  if (location) {
    await page.locator(location).pressSequentially(LOCATION_QUERY)
    await page.waitForTimeout(SUGGESTIONS_WAIT_MS)
    await page.keyboard.press('Escape')
  }
}
await context.close()
await browser.close()
scrubHar(harPath, site.keptHosts, site.droppedResponseHeaders)
console.log(`Recorded e2e/fixtures/${site.harName}`)
