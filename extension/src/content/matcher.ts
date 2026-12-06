import type { YesNo } from '../../../frontend/src/profileModel'
import type { FillPayload } from '../shared/messages'
import { normalizeText } from '../shared/normalize'
import { countryName, resolveCountry } from './countries'
import {
  type LegalQuestion,
  LEGAL_TEMPLATES,
  LOCATION_LABELS,
  NEGATION_WORDS,
  NO_OPTIONS,
  SELF_ID_LABELS,
  SELF_ID_OPTIONS,
  type SelfIdKey,
  type SystemField,
  TEXT_LABELS,
  type TextAnswerKey,
  YES_OPTIONS,
} from './dictionary'

/** `dropdown`: a single-select whose options are only known once it is opened (so `options` is empty). */
export type FieldKind = 'text' | 'textarea' | 'select' | 'combobox' | 'dropdown' | 'choice' | 'file'

/** What the matcher sees of a form field: no DOM, so it stays a pure function. */
export interface FieldInfo {
  /** Stable id within the form (a label's `for` value or an input's `name`, depending on the site). */
  key: string
  /** Set by the adapter for the site's own built-in fields (name, email, resume, EEO...). */
  system?: SystemField
  label: string
  kind: FieldKind
  /** Option texts for choice and select fields, as shown on the page. */
  options: string[]
  multiple: boolean
}

export interface MatchContext {
  data: Omit<FillPayload, 'resume'>
  /** The job's country code when the page states exactly one; legal questions without a country use it. */
  jobCountry: string | null
}

export type Match =
  | { type: 'text'; value: string }
  /** Select the option with exactly this text. */
  | { type: 'option'; option: string }
  /** Open the dropdown and pick its one option whose normalized text is in `wanted`. */
  | { type: 'choose'; wanted: readonly string[] }
  /**
   * Type `query` into the combobox and pick the option whose text normalizes to `want`. `city` and `countryCode`
   * are for sites that word their suggestions differently.
   */
  | { type: 'location'; query: string; want: string; city: string; countryCode: string | null }
  | { type: 'resume' }
  /** No answer: left empty (and highlighted when required). */
  | { type: 'none'; reason: string }

const none = (reason: string): Match => ({ type: 'none', reason })
const UNKNOWN_QUESTION = 'Not a question the extension knows how to answer.'

function lookupTable<K extends string>(table: Record<K, readonly string[]>): ReadonlyMap<string, K> {
  const map = new Map<string, K>()
  for (const [key, labels] of Object.entries(table) as [K, readonly string[]][]) {
    for (const label of labels) map.set(normalizeText(label), key)
  }
  return map
}
const TEXT_KEYS_BY_LABEL = lookupTable(TEXT_LABELS)
const SELF_ID_KEYS_BY_LABEL = lookupTable(SELF_ID_LABELS)
const LOCATION_LABEL_SET: ReadonlySet<string> = new Set(LOCATION_LABELS.map(normalizeText))

// ---- Answers from the profile ----

function textAnswer(key: TextAnswerKey, { data }: MatchContext): string {
  const personal = data.personal
  switch (key) {
    case 'fullName':
      return personal.firstName && personal.lastName ? `${personal.firstName} ${personal.lastName}` : ''
    case 'currentCompany':
      return data.currentJob?.company ?? ''
    case 'currentTitle':
      return data.currentJob?.title ?? ''
    case 'school':
      return data.latestSchool ?? ''
    case 'pronouns':
      return data.preferences.pronouns ?? ''
    default:
      return personal[key] ?? ''
  }
}

/** The one option whose normalized text is in `wanted`; null when none or several match. */
export function pickOption(options: string[], wanted: readonly string[]): string | null {
  const wantedSet = new Set(wanted.map(normalizeText))
  const matches = options.filter((option) => wantedSet.has(normalizeText(option)))
  return matches.length === 1 ? matches[0] : null
}

const isChoiceKind = (field: FieldInfo) => field.kind === 'choice' || field.kind === 'select' || field.kind === 'dropdown'
/** A question answered by picking exactly one option. */
const isSingleChoice = (field: FieldInfo) => isChoiceKind(field) && !field.multiple

/** The option to pick for `wanted`: chosen now when the options are known, or by the adapter once a dropdown opens. */
function optionMatch(field: FieldInfo, wanted: readonly string[], noMatchReason: string): Match {
  if (field.kind === 'dropdown') return { type: 'choose', wanted }
  const option = pickOption(field.options, wanted)
  return option ? { type: 'option', option } : none(noMatchReason)
}

function matchText(key: TextAnswerKey, field: FieldInfo, context: MatchContext): Match {
  const value = textAnswer(key, context)
  if (value === '') return none('Nothing saved for this in your profile.')
  if (isChoiceKind(field)) {
    if (field.multiple) return none(UNKNOWN_QUESTION)
    return optionMatch(field, [value], 'No option matches the answer saved in your profile.')
  }
  if (field.kind === 'text' || field.kind === 'textarea') return { type: 'text', value }
  return none(UNKNOWN_QUESTION)
}

function matchLocation(field: FieldInfo, { data }: MatchContext): Match {
  if (field.kind !== 'combobox' && field.kind !== 'text') return none(UNKNOWN_QUESTION)
  const { city, region, country } = data.personal
  if (!city || !country) return none('Add your city and country to your profile.')
  // The country is written the way forms list it ("United States", not "USA").
  const code = resolveCountry(country)
  const parts = [city, region, code ? countryName(code) : country].filter((part): part is string => !!part)
  const want = parts.join(', ')
  return field.kind === 'combobox' ? { type: 'location', query: city, want, city, countryCode: code } : { type: 'text', value: want }
}

/**
 * The stored answer to a self-ID question; a missing answer means "decline" (docs/ROADMAP.md, M1). The separate
 * Hispanic/Latino question is answered only when the stored ethnicity says so: any other race says nothing about it.
 */
function selfIdAnswer(question: SelfIdKey, { data }: MatchContext): string | null {
  if (question !== 'hispanic') return data.selfId[question] ?? 'decline'
  const ethnicity = data.selfId.ethnicity ?? 'decline'
  if (ethnicity === 'hispanic_latino') return 'yes'
  return ethnicity === 'decline' ? 'decline' : null
}

function matchSelfId(question: SelfIdKey, field: FieldInfo, context: MatchContext): Match {
  if (!isSingleChoice(field)) return none(UNKNOWN_QUESTION)
  const answer = selfIdAnswer(question, context)
  if (answer === null) return none('Your saved answers do not cover this question; answer it yourself.')
  return optionMatch(field, SELF_ID_OPTIONS[question][answer] ?? [], 'No option on this form matches your saved answer.')
}

// ---- Legal questions ----

interface LegalPattern {
  question: LegalQuestion
  pattern: RegExp
  hasCountry: boolean
}

const PLACEHOLDER = /\{(?:country|any)\}/
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** "are you authorized to work in {country}" → /^are you authorized to work in (.+)$/ */
function templateToPattern(template: string): RegExp {
  const literals = template.split(PLACEHOLDER).map((piece) => escapeRegExp(normalizeText(piece)))
  const source = literals.flatMap((literal, index) => [index > 0 ? '(.+)' : '', literal]).filter(Boolean).join(' ')
  return new RegExp(`^${source}$`)
}

const LEGAL_PATTERNS: LegalPattern[] = (Object.entries(LEGAL_TEMPLATES) as [LegalQuestion, string[]][]).flatMap(
  ([question, templates]) =>
    templates.map((template) => ({ question, pattern: templateToPattern(template), hasCountry: template.includes('{country}') })),
)

/** Null when the label is not a known legal question; otherwise an answer or the reason it was left empty. */
function matchLegal(normalizedLabel: string, field: FieldInfo, { data, jobCountry }: MatchContext): Match | null {
  for (const { question, pattern, hasCountry } of LEGAL_PATTERNS) {
    const found = normalizedLabel.match(pattern)
    if (!found) continue
    const captured = found.slice(1)
    if (captured.some((text) => NEGATION_WORDS.test(text))) return none('The wording is unusual; answer this yourself.')
    const code = hasCountry ? resolveCountry(captured[captured.length - 1]) : jobCountry
    if (!code) {
      return none(hasCountry ? 'This question does not name exactly one country.' : "The job's country is unclear; answer this yourself.")
    }
    const entry = data.eligibility[code]
    if (!entry) return none(`Add ${countryName(code)} in Eligibility to answer this.`)
    const answer: YesNo | '' = entry[question]
    if (answer === '') return none('Nothing saved for this in your profile.')
    if (!isSingleChoice(field)) return none(UNKNOWN_QUESTION)
    return optionMatch(field, answer === 'yes' ? YES_OPTIONS : NO_OPTIONS, 'The answer options are unusual; answer this yourself.')
  }
  return null
}

// ---- Recording answers (application history) ----

/** Text answers whose values may be kept in history; pronouns are treated as sensitive. */
const RECORDABLE_TEXT_KEYS: ReadonlySet<TextAnswerKey> = new Set(
  (Object.keys(TEXT_LABELS) as TextAnswerKey[]).filter((key) => key !== 'pronouns'),
)

const SELF_ID_KEYS: ReadonlySet<string> = new Set(Object.keys(SELF_ID_LABELS))
const isSelfIdKey = (key: string): key is SelfIdKey => SELF_ID_KEYS.has(key)

const isLegalLabel = (normalizedLabel: string) => LEGAL_PATTERNS.some(({ pattern }) => pattern.test(normalizedLabel))

/**
 * How a question's answer may be recorded at Submit, in matchField's order, without profile data:
 * `known` keeps the value, `sensitive` (eligibility, self-ID, pronouns) keeps only filled or declined, and
 * `unknown` (anything the dictionary doesn't recognize, and the resume) keeps only whether it was answered.
 */
export function answerCategory(field: FieldInfo): 'known' | 'sensitive' | 'unknown' {
  const { system } = field
  if (system === 'resume') return 'unknown'
  if (system === 'location') return 'known'
  if (system && isSelfIdKey(system)) return 'sensitive'
  if (system) return RECORDABLE_TEXT_KEYS.has(system as TextAnswerKey) ? 'known' : 'sensitive'

  const label = normalizeText(field.label)
  if (isLegalLabel(label) || SELF_ID_KEYS_BY_LABEL.has(label)) return 'sensitive'
  if (LOCATION_LABEL_SET.has(label)) return 'known'
  const textKey = TEXT_KEYS_BY_LABEL.get(label)
  if (textKey) return RECORDABLE_TEXT_KEYS.has(textKey) ? 'known' : 'sensitive'
  return 'unknown'
}

// ---- Entry point ----

/** Decides what goes into one field. Exact matches only: anything else is left empty for the user. */
export function matchField(field: FieldInfo, context: MatchContext): Match {
  const { system } = field
  if (system === 'resume') return field.kind === 'file' ? { type: 'resume' } : none(UNKNOWN_QUESTION)
  if (system === 'location') return matchLocation(field, context)
  if (system && isSelfIdKey(system)) return matchSelfId(system, field, context)
  if (system) return matchText(system, field, context)

  const label = normalizeText(field.label)
  const legal = matchLegal(label, field, context)
  if (legal) return legal
  const selfId = SELF_ID_KEYS_BY_LABEL.get(label)
  if (selfId) return matchSelfId(selfId, field, context)
  if (LOCATION_LABEL_SET.has(label)) return matchLocation(field, context)
  const textKey = TEXT_KEYS_BY_LABEL.get(label)
  if (textKey) return matchText(textKey, field, context)
  return none(UNKNOWN_QUESTION)
}
