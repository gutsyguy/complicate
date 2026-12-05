import { normalizeText } from '../shared/normalize'

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
// Fixed to English: job forms here are in English, whatever the browser's language is.
const englishNames = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' })

// Common short or alternative names that Intl.DisplayNames does not produce (all already normalized).
const ALIASES: Record<string, string> = {
  us: 'US',
  usa: 'US',
  'u s': 'US',
  'u s a': 'US',
  'united states of america': 'US',
  america: 'US',
  uk: 'GB',
  'u k': 'GB',
  'great britain': 'GB',
  britain: 'GB',
  england: 'GB',
  turkey: 'TR',
  'czech republic': 'CZ',
  korea: 'KR',
  'republic of korea': 'KR',
  holland: 'NL',
  uae: 'AE',
}

/** Country names that are also common US state or region names; a question using one is never answered. */
const AMBIGUOUS_NAMES: ReadonlySet<string> = new Set(['georgia'])

/** Normalized country name → ISO 3166-1 alpha-2 code. */
const CODES_BY_NAME: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>(Object.entries(ALIASES))
  for (const first of LETTERS) {
    for (const second of LETTERS) {
      const code = first + second
      const name = englishNames.of(code)
      if (name) map.set(normalizeText(name), code)
    }
  }
  return map
})()

/** The code for a single country name ("the United States", "Türkiye", "USA"), or null if not exactly one. */
export function resolveCountry(text: string): string | null {
  const name = normalizeText(text).replace(/^the /, '')
  if (AMBIGUOUS_NAMES.has(name)) return null
  return CODES_BY_NAME.get(name) ?? null
}

export function countryName(code: string): string {
  return englishNames.of(code) ?? code
}
