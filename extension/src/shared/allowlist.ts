// The only sites the extension runs on (docs/ROADMAP.md, M2). The manifest, the CI manifest check and the
// service worker's sender checks all read this list, so it is the single place to change.
export const ATS_HOSTS = ['jobs.ashbyhq.com', 'boards.greenhouse.io', 'job-boards.greenhouse.io', 'jobs.lever.co'] as const

export const ATS_MATCH_PATTERNS = ATS_HOSTS.map((host) => `https://${host}/*`)
const ATS_ORIGINS: ReadonlySet<string> = new Set(ATS_HOSTS.map((host) => `https://${host}`))

/** True only for an exact https origin on the allow-list (no subdomains, no http). */
export function isAllowedOrigin(origin: string | undefined): boolean {
  return origin !== undefined && ATS_ORIGINS.has(origin)
}
