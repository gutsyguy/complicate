// What a job page says about the job: its schema.org JobPosting (JSON-LD), and plain text from description HTML.
import { resolveCountry } from './countries'

/** Bounds the work on a hostile description before it is parsed. */
const MAX_DESCRIPTION_HTML_LENGTH = 200_000
const MAX_DESCRIPTION_TEXT_LENGTH = 20_000
const BLOCK_ELEMENTS = 'p, div, li, br, tr, h1, h2, h3, h4, h5, h6, ul, ol, section'
/** Elements whose text is code or markup, not part of the description. */
const NON_TEXT_ELEMENTS = 'script, style, template, noscript'
const MAX_BLANK_LINES = /\n{3,}/g

type JsonObject = Record<string, unknown>
const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value])
const nameOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : isObject(value) && 'name' in value ? String(value.name) : undefined

/** Every JobPosting in the page's JSON-LD, including ones inside an array root or an `@graph`. */
function jobPostings(): JsonObject[] {
  const postings: JsonObject[] = []
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(script.textContent ?? '')
    } catch {
      continue
    }
    for (const entry of asList(parsed).flatMap((item) => (isObject(item) && '@graph' in item ? asList(item['@graph']) : [item]))) {
      if (isObject(entry) && entry['@type'] === 'JobPosting') postings.push(entry)
    }
  }
  return postings
}

/** The job's country when the page's job data names exactly one (all locations and applicant requirements agree). */
export function jobCountry(): string | null {
  const countries = new Set<string | null>()
  for (const posting of jobPostings()) {
    for (const place of asList(posting.jobLocation)) {
      const address = (place as { address?: { addressCountry?: unknown } } | null)?.address
      const name = nameOf(address?.addressCountry)
      if (name) countries.add(resolveCountry(name))
    }
    for (const requirement of asList(posting.applicantLocationRequirements)) {
      const name = nameOf(requirement)
      if (name) countries.add(resolveCountry(name))
    }
  }
  const [only] = countries
  return countries.size === 1 && only ? only : null
}

/** Plain text from description HTML, parsed in an inert document (no scripts run, nothing loads). */
export function htmlToText(html: string): string {
  const parsed = new DOMParser().parseFromString(html.slice(0, MAX_DESCRIPTION_HTML_LENGTH), 'text/html')
  for (const element of parsed.body.querySelectorAll(NON_TEXT_ELEMENTS)) element.remove()
  for (const element of parsed.body.querySelectorAll(BLOCK_ELEMENTS)) element.append('\n')
  const text = (parsed.body.textContent ?? '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(MAX_BLANK_LINES, '\n\n')
    .trim()
  return text.slice(0, MAX_DESCRIPTION_TEXT_LENGTH)
}

export interface JobInfo {
  company: string
  role: string
  /** Plain text. */
  description: string
  /** The posting's own id, for pages whose URL doesn't carry one (embedded job boards). */
  jobIdHint: string | null
}

export const NO_JOB_INFO: JobInfo = { company: '', role: '', description: '', jobIdHint: null }

function postingId(posting: JsonObject | undefined): string | null {
  const identifier = posting?.identifier
  const id = isObject(identifier) ? identifier.value : identifier
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null
}

/** The posting's own id; cheap (no description parsing), for reporting the form. */
export function jobIdHint(): string | null {
  return postingId(jobPostings()[0])
}

/** What the page's JobPosting data says about the job; empty strings when it has none. */
export function jobInfo(): JobInfo {
  const [posting] = jobPostings()
  if (!posting) return NO_JOB_INFO
  return {
    company: nameOf(posting.hiringOrganization)?.trim() ?? '',
    role: typeof posting.title === 'string' ? posting.title.trim() : '',
    description: typeof posting.description === 'string' ? htmlToText(posting.description) : '',
    jobIdHint: postingId(posting),
  }
}
