const COMBINING_MARKS = /\p{M}+/gu
const REQUIRED_OR_OPTIONAL_MARKERS = /\*|\(optional\)|\(required\)/g
const APOSTROPHES = /['’‘`]/g
const NON_WORD = /[^\p{L}\p{N}]+/gu

/**
 * Canonical form for comparing labels and option texts: lowercase, diacritics removed, required and
 * optional markers dropped, apostrophes removed ("don't" → "dont"), and all other punctuation collapsed to
 * single spaces. Matching is exact on this form; nothing is fuzzy.
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(REQUIRED_OR_OPTIONAL_MARKERS, ' ')
    .replace(APOSTROPHES, '')
    .replace(NON_WORD, ' ')
    .trim()
}
