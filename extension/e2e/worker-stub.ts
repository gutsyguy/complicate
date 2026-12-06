// Stands in for the files Worker in e2e tests: the real one rejects the emulator's unsigned tokens (and has
// its own tests in worker/). Serves e2e/fixtures/resume.pdf for any `<id>.pdf` with a Bearer token.
// Ids starting with "fail-" always answer 500, "flaky-" answers 500 to the first request only, and
// "expired-" answers 401 to the first request only (so the extension must refresh its token).
// Ids starting with "keywords-" serve the resumes with known text (e2e/fixtures/resume-keywords.pdf or .docx).
// It also stands in for Greenhouse's S3 bucket (S3_UPLOAD_PATH): uploads are accepted and dropped, so the page's
// own upload runs (with real progress events, which a Playwright-fulfilled request never sends) and nothing leaves.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

export const WORKER_STUB_PORT = 8788
const RESUME = readFileSync(new URL('./fixtures/resume.pdf', import.meta.url))
const KEYWORD_RESUMES = {
  pdf: { body: readFileSync(new URL('./fixtures/resume-keywords.pdf', import.meta.url)), type: 'application/pdf' },
  docx: {
    body: readFileSync(new URL('./fixtures/resume-keywords.docx', import.meta.url)),
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
}
export const S3_UPLOAD_PATH = '/s3-upload'
const S3_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST',
  'Access-Control-Allow-Headers': '*',
  // Chrome asks before an https page may reach a local server (Private Network Access).
  'Access-Control-Allow-Private-Network': 'true',
}
const FILE_PATH = /^\/v1\/files\/([A-Za-z0-9-]+\.(pdf|docx))$/
const failedOnce = new Set<string>()

if (import.meta.url === `file://${process.argv[1]}`) {
  createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/health') return response.end('ok')
    if (url.pathname === S3_UPLOAD_PATH) {
      if (request.method === 'OPTIONS') return response.writeHead(204, S3_CORS).end()
      request.resume()
      return request.on('end', () => response.writeHead(201, { ...S3_CORS, 'Content-Type': 'application/xml' }).end('<PostResponse/>'))
    }
    const [, id, extension] = url.pathname.match(FILE_PATH) ?? []
    if (request.method !== 'GET' || !id) return response.writeHead(404).end()
    if (!request.headers.authorization?.startsWith('Bearer ')) return response.writeHead(401).end()
    if (id.startsWith('fail-')) return response.writeHead(500).end()
    for (const [prefix, status] of [['flaky-', 500], ['expired-', 401]] as const) {
      if (id.startsWith(prefix) && !failedOnce.has(id)) {
        failedOnce.add(id)
        return response.writeHead(status).end()
      }
    }
    if (id.startsWith('keywords-')) {
      const resume = KEYWORD_RESUMES[extension as keyof typeof KEYWORD_RESUMES]
      return response.writeHead(200, { 'Content-Type': resume.type }).end(resume.body)
    }
    if (extension !== 'pdf') return response.writeHead(404).end()
    response.writeHead(200, { 'Content-Type': 'application/pdf' }).end(RESUME)
  }).listen(WORKER_STUB_PORT)
}
