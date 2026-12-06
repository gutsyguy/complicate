import { ATS_MATCH_PATTERNS } from './src/shared/allowlist.ts'

const DESCRIPTION = 'Fills job applications on Ashby, Greenhouse and Lever from your saved profile. You review every answer and press Submit.'
const OAUTH_SCOPES = ['openid', 'email', 'profile']

/** The extension manifest (MV3), generated per build mode from the env files (see .env.example). */
export function buildManifest(env: Record<string, string>, version: string) {
  const workerUrl = env.VITE_WORKER_URL
  return {
    manifest_version: 3,
    name: 'Complicate',
    version,
    description: DESCRIPTION,
    // activeTab only lets the popup see which tab is open; storage holds the last-used resume choice.
    permissions: ['identity', 'storage', 'activeTab'],
    // Lets the service worker download resumes from the Worker without a CORS change to it.
    host_permissions: workerUrl ? [`${new URL(workerUrl).origin}/*`] : [],
    background: { service_worker: 'background.js', type: 'module' },
    action: { default_popup: 'popup/index.html', default_title: 'Complicate' },
    content_scripts: [{ matches: ATS_MATCH_PATTERNS, js: ['content.js'], all_frames: true, run_at: 'document_idle' }],
    ...(env.VITE_GOOGLE_OAUTH_CLIENT_ID && { oauth2: { client_id: env.VITE_GOOGLE_OAUTH_CLIENT_ID, scopes: OAUTH_SCOPES } }),
    // Public key that keeps the extension id stable (the OAuth client is bound to that id).
    ...(env.VITE_EXTENSION_PUBLIC_KEY && { key: env.VITE_EXTENSION_PUBLIC_KEY }),
  }
}
