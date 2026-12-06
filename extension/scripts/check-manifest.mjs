// CI gate on a production build (docs/ROADMAP.md, M2: "CI checks the manifest"). Fails when the extension
// could run or reach further than the allow-list, or when test-only code shipped in the bundle.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ALLOWED_MATCHES = new Set([
  'https://jobs.ashbyhq.com/*',
  'https://boards.greenhouse.io/*',
  'https://job-boards.greenhouse.io/*',
  'https://jobs.lever.co/*',
])
const ALLOWED_PERMISSIONS = new Set(['identity', 'storage', 'activeTab'])
const FORBIDDEN_IN_BUNDLE = ['e2eSignIn', 'connectAuthEmulator', 'localhost:9099', 'localhost:8080']

const distDir = process.argv[2] ?? 'dist'
const manifest = JSON.parse(readFileSync(join(distDir, 'manifest.json'), 'utf8'))
const problems = []

for (const permission of manifest.permissions ?? []) {
  if (!ALLOWED_PERMISSIONS.has(permission)) problems.push(`permission "${permission}" is not allowed`)
}
if (manifest.optional_permissions?.length || manifest.optional_host_permissions?.length) {
  problems.push('optional permissions need a review before they are added')
}
for (const pattern of manifest.host_permissions ?? []) {
  if (!/^https:\/\/[^/*]+\/\*$/.test(pattern)) problems.push(`host permission "${pattern}" must be one exact https origin`)
  if (/localhost|127\.0\.0\.1/.test(pattern)) problems.push(`host permission "${pattern}" points at a local server`)
}
for (const script of manifest.content_scripts ?? []) {
  for (const pattern of script.matches ?? []) {
    if (!ALLOWED_MATCHES.has(pattern)) problems.push(`content script match "${pattern}" is outside the allow-list`)
  }
  if (script.include_globs || script.exclude_matches || script.match_origin_as_fallback) {
    problems.push('content scripts may only use the plain allow-listed matches')
  }
}
if (JSON.stringify(manifest).includes('<all_urls>')) problems.push('"<all_urls>" is not allowed')
if (manifest.externally_connectable) problems.push('externally_connectable would let web pages message the extension')
if (manifest.web_accessible_resources) problems.push('web_accessible_resources would expose extension files to pages')

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* files(path)
    else yield path
  }
}
for (const path of files(distDir)) {
  if (!/\.(m?js|html)$/.test(path)) continue
  const text = readFileSync(path, 'utf8')
  for (const needle of FORBIDDEN_IN_BUNDLE) {
    if (text.includes(needle)) problems.push(`${path} contains test-only code ("${needle}")`)
  }
}

if (problems.length > 0) {
  console.error(`Manifest check failed for ${distDir}:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log(`Manifest check passed for ${distDir}.`)
