// Stands in for the files Worker in e2e tests: the real one rejects the emulator's unsigned tokens (and has
// its own tests in worker/). Serves e2e/fixtures/resume.pdf for any `<id>.pdf` with a Bearer token.
// Ids starting with "fail-" always answer 500, "flaky-" answers 500 to the first request only, and
// "expired-" answers 401 to the first request only (so the extension must refresh its token).
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

export const WORKER_STUB_PORT = 8788
const RESUME = readFileSync(new URL('./fixtures/resume.pdf', import.meta.url))
const FILE_PATH = /^\/v1\/files\/([A-Za-z0-9-]+\.pdf)$/
const failedOnce = new Set<string>()

if (import.meta.url === `file://${process.argv[1]}`) {
  createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname === '/health') return response.end('ok')
    const id = url.pathname.match(FILE_PATH)?.[1]
    if (request.method !== 'GET' || !id) return response.writeHead(404).end()
    if (!request.headers.authorization?.startsWith('Bearer ')) return response.writeHead(401).end()
    if (id.startsWith('fail-')) return response.writeHead(500).end()
    for (const [prefix, status] of [['flaky-', 500], ['expired-', 401]] as const) {
      if (id.startsWith(prefix) && !failedOnce.has(id)) {
        failedOnce.add(id)
        return response.writeHead(status).end()
      }
    }
    response.writeHead(200, { 'Content-Type': 'application/pdf' }).end(RESUME)
  }).listen(WORKER_STUB_PORT)
}
