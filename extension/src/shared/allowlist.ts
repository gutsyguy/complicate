import type { AtsId } from '../../../frontend/src/profileModel'

// The only sites the extension runs on (docs/ROADMAP.md, M2). The manifest, the CI manifest check and the
// service worker's sender checks all read this list, so it is the single place to change.
// boards.greenhouse.io now redirects to job-boards.greenhouse.io; it stays listed for links and embeds that use it.
const ATS_BY_HOST = {
  'jobs.ashbyhq.com': 'ashby',
  'boards.greenhouse.io': 'greenhouse',
  'job-boards.greenhouse.io': 'greenhouse',
  'jobs.lever.co': 'lever',
} as const satisfies Record<string, AtsId>

export const ATS_HOSTS = Object.keys(ATS_BY_HOST) as (keyof typeof ATS_BY_HOST)[]

export const ATS_MATCH_PATTERNS = ATS_HOSTS.map((host) => `https://${host}/*`)
const ATS_ORIGINS: ReadonlySet<string> = new Set(ATS_HOSTS.map((host) => `https://${host}`))

/** True only for an exact https origin on the allow-list (no subdomains, no http). */
export function isAllowedOrigin(origin: string | undefined): boolean {
  return origin !== undefined && ATS_ORIGINS.has(origin)
}

/** The job site an exact allow-listed host belongs to; null for any other host. */
export function atsOfHost(host: string): AtsId | null {
  return Object.hasOwn(ATS_BY_HOST, host) ? ATS_BY_HOST[host as keyof typeof ATS_BY_HOST] : null
}
