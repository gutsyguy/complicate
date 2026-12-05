import { expect, type Page, test as base } from '@playwright/test'
import { E2E_ORIGIN } from './origin'

// Matches VITE_WORKER_URL in .env.e2e. The real Worker rejects emulator tokens (and has its own
// tests), so the browser's calls to it are answered by an in-memory stub.
const WORKER_FILES_URL = 'http://localhost:8787/v1/files/**'
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': E2E_ORIGIN,
  'Access-Control-Allow-Methods': 'GET, PUT',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Content-SHA256',
  'Access-Control-Expose-Headers': 'Retry-After',
}

export interface WorkerStub {
  /** Stored files by id. */
  files: Map<string, Buffer>
  /** Makes the next n PUTs fail with 503, as during a key outage. */
  failNextPuts: (count: number) => void
  downloads: string[]
}

async function stubWorker(page: Page): Promise<WorkerStub> {
  const stub: WorkerStub = { files: new Map(), failNextPuts: () => {}, downloads: [] }
  let putsToFail = 0
  stub.failNextPuts = (count) => {
    putsToFail = count
  }
  await page.route(WORKER_FILES_URL, async (route) => {
    const request = route.request()
    const id = new URL(request.url()).pathname.split('/').pop() ?? ''
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS_HEADERS })
    if (request.method() === 'PUT') {
      if (putsToFail > 0) {
        putsToFail--
        return route.fulfill({ status: 503, headers: { ...CORS_HEADERS, 'Retry-After': '1' }, json: { error: 'unavailable' } })
      }
      stub.files.set(id, request.postDataBuffer() ?? Buffer.alloc(0))
      return route.fulfill({ status: 201, headers: CORS_HEADERS, json: { id } })
    }
    const body = stub.files.get(id)
    if (!body) return route.fulfill({ status: 404, headers: CORS_HEADERS, json: { error: 'file not found' } })
    stub.downloads.push(id)
    return route.fulfill({ status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/pdf' }, body })
  })
  return stub
}

/** Signs in through the Auth emulator as a fresh Google user, so tests never share data. Returns the uid. */
async function signIn(page: Page, testId: string): Promise<string> {
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible()
  const email = `${testId}-${Date.now()}@example.com`
  const uid = await page.evaluate(
    async (address) =>
      (await (window as unknown as { e2eSignIn: (e: string) => Promise<{ user: { uid: string } }> }).e2eSignIn(address)).user.uid,
    email,
  )
  await expect(page.getByText(`Signed in as ${email}`)).toBeVisible()
  return uid
}

// `provide` is Playwright's fixture callback (named `use` in its docs; renamed so the React hooks lint rule ignores it).
export const test = base.extend<{ worker: WorkerStub; signedIn: string; uid: string }>({
  worker: async ({ page }, provide) => {
    await provide(await stubWorker(page))
  },
  // Automatic: every test starts signed in as its own user.
  signedIn: [
    async ({ page }, provide, testInfo) => {
      await provide(await signIn(page, testInfo.titlePath.join('-').replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 40)))
    },
    { auto: true },
  ],
  /** The signed-in test user's uid, for seeding data the app only reads. */
  uid: async ({ signedIn }, provide) => {
    await provide(signedIn)
  },
})

export { expect }

/** A tiny but well-formed-enough PDF; `marker` makes each file's hash unique. */
export function pdfFile(name: string, marker: string) {
  return {
    name,
    mimeType: 'application/pdf',
    buffer: Buffer.from(`%PDF-1.4\n% ${marker}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`),
  }
}

/** Starts with the zip header, which is how DOCX files are detected. */
export function docxFile(name: string) {
  return { name, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('PK\x03\x04docx-ish') }
}
