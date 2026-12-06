import { KEYWORD_DICTIONARY, type KeywordEntry } from './keywordDictionary'

/** More than this many keywords stops being a useful checklist. */
export const MAX_KEYWORDS = 60
/** Shorter profile skills would match stray letters, so they are left to the dictionary's aliases. */
const MIN_SKILL_LENGTH = 2
/** Below this length a trailing "s" is part of the word (aws, css, ios), not a plural. */
const MIN_PLURAL_LENGTH = 4

/** A word broken across lines by a hyphen in a PDF: "develop-\nment". */
const LINE_BREAK_HYPHEN = /(\p{L})-[ \t]*\r?\n[ \t]*(\p{L})/gu
const COMBINING_MARKS = /\p{M}+/gu
/** Everything except letters, digits, "+" and "#" separates words, so "C++" and "C#" survive. */
const SEPARATORS = /[^\p{L}\p{N}+#]+/u

/** One keyword and the normalized phrases that count as a mention of it. */
export interface Keyword {
  label: string
  /** Matched against lowercased text. */
  phrases: string[]
  /** Matched only with this exact capitalization. */
  casedPhrases: string[]
}

const singular = (token: string) =>
  token.length >= MIN_PLURAL_LENGTH && token.endsWith('s') && !token.endsWith('ss') ? token.slice(0, -1) : token

/**
 * Canonical form for keyword matching: hyphenated line breaks rejoined, ligatures expanded (NFKC), diacritics
 * removed, punctuation collapsed to single spaces, and a plural "s" dropped. Lowercased unless `keepCase`.
 * Separate from normalizeText (shared/normalize.ts), which drops "+" and "#" for form labels.
 */
export function normalizeForKeywords(text: string, keepCase = false): string {
  const plain = text.replace(LINE_BREAK_HYPHEN, '$1$2').normalize('NFKC').normalize('NFKD').replace(COMBINING_MARKS, '')
  const cased = keepCase ? plain : plain.toLowerCase()
  return cased.split(SEPARATORS).filter(Boolean).map(singular).join(' ')
}

function toKeyword(entry: KeywordEntry): Keyword {
  const labelMatch = entry.labelMatch ?? 'any'
  const phrases = [...(labelMatch === 'any' ? [entry.label] : []), ...(entry.aliases ?? [])]
  const casedPhrases = [...(labelMatch === 'cased' ? [entry.label] : []), ...(entry.casedAliases ?? [])]
  return {
    label: entry.label,
    phrases: phrases.map((phrase) => normalizeForKeywords(phrase)),
    casedPhrases: casedPhrases.map((phrase) => normalizeForKeywords(phrase, true)),
  }
}

const DICTIONARY_KEYWORDS: readonly Keyword[] = KEYWORD_DICTIONARY.map(toKeyword)

/** Every phrase the dictionary knows in any form, including words it only accepts capitalized or via aliases. */
const DICTIONARY_PHRASES: ReadonlySet<string> = new Set(
  KEYWORD_DICTIONARY.flatMap((entry) =>
    [entry.label, ...(entry.aliases ?? []), ...(entry.casedAliases ?? [])].map((phrase) => normalizeForKeywords(phrase)),
  ),
)

/** Text prepared once for many phrase lookups; padded so every phrase can be matched as whole words. */
interface SearchText {
  lower: string
  cased: string
}

const prepare = (text: string): SearchText => ({
  lower: ` ${normalizeForKeywords(text)} `,
  cased: ` ${normalizeForKeywords(text, true)} `,
})

/** Where the keyword is first mentioned (whole words only), or -1. */
function firstMention(keyword: Keyword, text: SearchText): number {
  let first = -1
  const consider = (position: number) => {
    if (position >= 0 && (first < 0 || position < first)) first = position
  }
  for (const phrase of keyword.phrases) consider(text.lower.indexOf(` ${phrase} `))
  for (const phrase of keyword.casedPhrases) consider(text.cased.indexOf(` ${phrase} `))
  return first
}

/**
 * The user's own skills as keywords, except ones the dictionary already covers (it knows their aliases and
 * which everyday words, like "go", must not match on their own) and ones too short to match safely.
 */
function skillKeywords(skills: readonly string[]): Keyword[] {
  const seen = new Set<string>()
  const keywords: Keyword[] = []
  for (const skill of skills) {
    const phrase = normalizeForKeywords(skill)
    if (phrase.length < MIN_SKILL_LENGTH || DICTIONARY_PHRASES.has(phrase) || seen.has(phrase)) continue
    seen.add(phrase)
    keywords.push({ label: skill.trim(), phrases: [phrase], casedPhrases: [] })
  }
  return keywords
}

/** Known keywords and profile skills mentioned in the job description, in the order they first appear. */
export function extractKeywords(description: string, skills: readonly string[] = []): Keyword[] {
  const text = prepare(description)
  return [...DICTIONARY_KEYWORDS, ...skillKeywords(skills)]
    .map((keyword) => ({ keyword, position: firstMention(keyword, text) }))
    .filter(({ position }) => position >= 0)
    .sort((a, b) => a.position - b.position)
    .slice(0, MAX_KEYWORDS)
    .map(({ keyword }) => keyword)
}

export interface KeywordComparison {
  found: string[]
  missing: string[]
}

/** Splits keywords by whether the resume mentions them, keeping their order. */
export function compareKeywords(keywords: readonly Keyword[], resumeText: string): KeywordComparison {
  const text = prepare(resumeText)
  const found: string[] = []
  const missing: string[] = []
  for (const keyword of keywords) (firstMention(keyword, text) >= 0 ? found : missing).push(keyword.label)
  return { found, missing }
}
