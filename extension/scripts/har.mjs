// Shared by the e2e recorders (scripts/record-*.mjs). Needs the `zip` and `unzip` commands.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SESSION_HEADERS = new Set(['cookie', 'set-cookie'])
/** Per-visit tokens a page embeds in its HTML (Rails/CSRF): their values are blanked. */
const PAGE_TOKENS = [
  /(name="(?:authenticity_token|csrf[-_]token|_csrf)"[^>]*?value=")[^"]*(")/gi,
  /(<meta[^>]+name="csrf-token"[^>]+content=")[^"]*(")/gi,
]

/** Signed upload policies (Greenhouse hands each visitor one for its S3 bucket): usable credentials, so redacted. */
const UPLOAD_CREDENTIALS = /("(?:policy|x-amz-signature|x-amz-credential|x-amz-security-token|AWSAccessKeyId|signature)":\s*")[^"]*(")/gi
PAGE_TOKENS.push(UPLOAD_CREDENTIALS)

const scrubTokens = (text) => PAGE_TOKENS.reduce((result, pattern) => result.replace(pattern, '$1redacted$2'), text)

/**
 * Drops entries outside `keptHosts`, every cookie header (session and tracking tokens), per-visit page tokens and
 * any `droppedResponseHeaders` (lowercase names) from the recording.
 */
export function scrubHar(zipPath, keptHosts, droppedResponseHeaders = []) {
  const dropped = new Set(droppedResponseHeaders)
  const work = mkdtempSync(join(tmpdir(), 'complicate-har-'))
  try {
    execFileSync('unzip', ['-q', zipPath, '-d', work])
    const harPath = join(work, 'har.har')
    const har = JSON.parse(readFileSync(harPath, 'utf8'))
    har.log.entries = har.log.entries.filter((entry) => keptHosts.test(entry.request.url))
    for (const entry of har.log.entries) {
      for (const part of [entry.request, entry.response]) {
        part.headers = part.headers.filter((header) => !SESSION_HEADERS.has(header.name.toLowerCase()))
        part.cookies = []
      }
      entry.response.headers = entry.response.headers.filter((header) => !dropped.has(header.name.toLowerCase()))
      const content = entry.response.content
      if (typeof content?.text === 'string' && !content.encoding) content.text = scrubTokens(content.text)
    }
    writeFileSync(harPath, JSON.stringify(har))
    rmSync(zipPath)
    execFileSync('zip', ['-q', '-j', '-r', zipPath, work])
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
