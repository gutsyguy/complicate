// Ashby's application form (jobs.ashbyhq.com). Selectors use Ashby's stable `ashby-application-form-*`
// class names, observed on live forms; the hashed CSS-module classes are only used for the required marker.
import { normalizeText } from '../shared/normalize'
import { resolveCountry } from './countries'
import type { FieldInfo, FieldKind } from './matcher'

export const ASHBY_HOST = 'jobs.ashbyhq.com'
const FORM_CONTAINER = '.ashby-application-form-container'
const QUESTION_TITLE = '.ashby-application-form-question-title'
/** A question's container: a field entry, or the fieldset of a radio or checkbox group. */
const FIELD_CONTAINER = '.ashby-application-form-field-entry, fieldset'
const YES_NO_OPTION = '.ashby-application-form-input-yesno-option'
export const SUBMIT_BUTTON = '.ashby-application-form-submit-button'
const REQUIRED_LABEL_CLASS = /(^|\s)_required_/
const TEXT_INPUT_TYPES = new Set(['text', 'email', 'tel', 'url', 'number', ''])
const MIN_VISIBLE_SIZE_PX = 2

const OPTION_WAIT_MS = 5_000
const UPLOAD_WAIT_MS = 15_000
const POLL_MS = 100
/** How long a written value must survive (React re-renders, Ashby's draft save) before it counts. */
const SETTLE_MS = 300

type Control =
  | { kind: 'text'; element: HTMLInputElement | HTMLTextAreaElement }
  | { kind: 'select'; element: HTMLSelectElement }
  | { kind: 'combobox'; element: HTMLInputElement }
  | { kind: 'yesno'; buttons: HTMLButtonElement[] }
  | { kind: 'radio' | 'checkbox'; inputs: HTMLInputElement[] }
  | { kind: 'file'; element: HTMLInputElement }
  | { kind: 'unsupported' }

export interface AshbyField extends FieldInfo {
  required: boolean
  container: HTMLElement
  control: Control
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor<T>(probe: () => T | null | undefined, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() >= deadline) return null
    await sleep(POLL_MS)
  }
}

// ---- Detection and extraction ----

export function detect(): boolean {
  return location.hostname === ASHBY_HOST && document.querySelector(FORM_CONTAINER) !== null
}


/** Hidden, zero-size and off-page elements are skipped, so honeypot fields are never filled. */
function isVisible(element: Element): boolean {
  if (element.closest('[hidden], [aria-hidden="true"], [inert]')) return false
  const style = getComputedStyle(element)
  if (style.visibility === 'hidden' || style.display === 'none') return false
  const rect = element.getBoundingClientRect()
  if (rect.width < MIN_VISIBLE_SIZE_PX || rect.height < MIN_VISIBLE_SIZE_PX) return false
  return rect.right + scrollX > 0 && rect.bottom + scrollY > 0
}

/**
 * A visible question can still hide its input (another honeypot pattern). File inputs are always visually
 * hidden behind an upload button, so they are judged by their container alone.
 */
function isControlVisible(control: Control): boolean {
  switch (control.kind) {
    case 'text':
    case 'select':
    case 'combobox':
      return control.element.type !== 'hidden' && isVisible(control.element)
    case 'yesno':
      return control.buttons.some(isVisible)
    default:
      return true
  }
}

const textOf = (element: Element | null | undefined) => element?.textContent?.trim() ?? ''
const optionLabel = (input: HTMLInputElement) => textOf(input.labels?.[0])

function findControl(container: HTMLElement): Control {
  const file = container.querySelector<HTMLInputElement>('input[type=file]')
  if (file) return { kind: 'file', element: file }
  const yesNo = [...container.querySelectorAll<HTMLButtonElement>(YES_NO_OPTION)]
  if (yesNo.length > 0) return { kind: 'yesno', buttons: yesNo }
  const radios = [...container.querySelectorAll<HTMLInputElement>('input[type=radio]')]
  if (radios.length > 0) return { kind: 'radio', inputs: radios }
  const checkboxes = [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].filter(isVisible)
  if (checkboxes.length > 0) return { kind: 'checkbox', inputs: checkboxes }
  const combobox = container.querySelector<HTMLInputElement>('input[role=combobox]')
  if (combobox) return { kind: 'combobox', element: combobox }
  const select = container.querySelector('select')
  if (select) return { kind: 'select', element: select }
  const textarea = container.querySelector('textarea')
  if (textarea) return { kind: 'text', element: textarea }
  const input = [...container.querySelectorAll('input')].find((candidate) => TEXT_INPUT_TYPES.has(candidate.type))
  if (input) return { kind: 'text', element: input }
  return { kind: 'unsupported' }
}

function describeControl(control: Control): { kind: FieldKind; options: string[]; multiple: boolean } {
  switch (control.kind) {
    case 'text':
      return { kind: control.element instanceof HTMLTextAreaElement ? 'textarea' : 'text', options: [], multiple: false }
    case 'select':
      return { kind: 'select', options: [...control.element.options].filter((o) => o.value !== '').map((o) => o.text.trim()), multiple: control.element.multiple }
    case 'combobox':
      return { kind: 'combobox', options: [], multiple: false }
    case 'yesno':
      return { kind: 'choice', options: control.buttons.map((button) => textOf(button)), multiple: false }
    case 'radio':
      return { kind: 'choice', options: control.inputs.map(optionLabel), multiple: false }
    // Checkbox groups ("select all that apply") and single consent boxes are never answered.
    case 'checkbox':
      return { kind: 'choice', options: control.inputs.map(optionLabel), multiple: true }
    case 'file':
      return { kind: 'file', options: [], multiple: false }
    case 'unsupported':
      return { kind: 'text', options: [], multiple: true }
  }
}

/** Every visible question on the form, in page order. Ashby can split a form into several containers (the EEO questions have their own). */
export function extract(): AshbyField[] {
  const fields: AshbyField[] = []
  for (const title of document.querySelectorAll<HTMLLabelElement>(`${FORM_CONTAINER} ${QUESTION_TITLE}`)) {
    const container = title.closest<HTMLElement>(FIELD_CONTAINER)
    const key = title.htmlFor || title.getAttribute('for') || ''
    if (!container || key === '' || !isVisible(container)) continue
    const control = findControl(container)
    if (!isControlVisible(control)) continue
    fields.push({
      key,
      label: textOf(title),
      required: REQUIRED_LABEL_CLASS.test(title.className),
      container,
      control,
      ...describeControl(control),
    })
  }
  return fields
}

/** The question an element belongs to (its stable key and container), or null outside any question. */
export function questionOf(element: Element): { key: string; container: HTMLElement } | null {
  const container = element.closest<HTMLElement>(FIELD_CONTAINER)
  const title = container?.querySelector<HTMLLabelElement>(QUESTION_TITLE)
  return container && title?.htmlFor ? { key: title.htmlFor, container } : null
}

// ---- Job details (from the page's JSON-LD JobPosting) ----

/** Ashby replaces the form with this once a submission is accepted. Verify on a live dry run. */
const SUCCESS_CONTAINER = '.ashby-application-form-success-container'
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

/** Plain text from the description's HTML, parsed in an inert document (no scripts run, nothing loads). */
function htmlToText(html: string): string {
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

function postingId(posting: JsonObject | undefined): string | null {
  const identifier = posting?.identifier
  const id = isObject(identifier) ? identifier.value : identifier
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null
}

/** The posting's own id; cheap (no description parsing), for reporting the form. */
export function jobIdHint(): string | null {
  return postingId(jobPostings()[0])
}

/** What the page says about the job; empty strings when it has no JobPosting data. */
export function jobInfo(): JobInfo {
  const [posting] = jobPostings()
  if (!posting) return { company: '', role: '', description: '', jobIdHint: null }
  return {
    company: nameOf(posting.hiringOrganization)?.trim() ?? '',
    role: typeof posting.title === 'string' ? posting.title.trim() : '',
    description: typeof posting.description === 'string' ? htmlToText(posting.description) : '',
    jobIdHint: postingId(posting),
  }
}

/** True while the application form is on the page. */
export function formPresent(): boolean {
  return document.querySelector(FORM_CONTAINER) !== null
}

/** Ashby's own success view: the form is gone and the confirmation is showing. */
export function submissionConfirmed(): boolean {
  return !formPresent() && document.querySelector(SUCCESS_CONTAINER) !== null
}

// ---- Reading values ----

/** The field's current value as text; '' when nothing is entered or chosen. */
export function readValue(field: AshbyField): string {
  const { control } = field
  switch (control.kind) {
    case 'text':
    case 'combobox':
      return control.element.value.trim()
    case 'select':
      return control.element.value === '' ? '' : (control.element.selectedOptions[0]?.text.trim() ?? '')
    case 'yesno':
      return textOf(control.buttons.find((button) => button.getAttribute('aria-pressed') === 'true'))
    case 'radio':
    case 'checkbox':
      return control.inputs.filter((input) => input.checked).map(optionLabel).join(', ')
    case 'file':
      // Ashby swaps "Upload File" for the file name and a "Replace" button once a file is attached.
      return control.element.files?.length || [...field.container.querySelectorAll('button')].some((b) => /^replace$/i.test(textOf(b)))
        ? 'attached'
        : ''
    case 'unsupported':
      return ''
  }
}

// ---- Writing values ----

/** Sets a value the way typing would, so React-controlled inputs keep it (native setter, then events). */
function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const prototype = Object.getPrototypeOf(element) as object
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  if (setter) setter.call(element, value)
  else element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

/** Clicks only elements inside the question's own container, never the submit button. */
function safeClick(field: AshbyField, element: HTMLElement) {
  if (!field.container.contains(element) || element.closest(SUBMIT_BUTTON)) return
  element.click()
}

export async function writeText(field: AshbyField, value: string): Promise<boolean> {
  if (field.control.kind !== 'text') return false
  const input = field.control.element
  setNativeValue(input, value)
  input.dispatchEvent(new Event('blur', { bubbles: true }))
  await sleep(SETTLE_MS)
  if (readValue(field) === value.trim()) return true
  // Don't leave a cut-off or altered answer behind: the field is flagged empty instead.
  setNativeValue(input, '')
  return false
}

export async function writeOption(field: AshbyField, option: string): Promise<boolean> {
  const { control } = field
  if (control.kind === 'yesno') {
    const button = control.buttons.find((candidate) => textOf(candidate) === option)
    if (!button) return false
    safeClick(field, button)
  } else if (control.kind === 'radio') {
    const input = control.inputs.find((candidate) => optionLabel(candidate) === option)
    if (!input) return false
    safeClick(field, input)
  } else if (control.kind === 'select') {
    const choice = [...control.element.options].find((candidate) => candidate.text.trim() === option)
    if (!choice) return false
    setNativeValue(control.element, choice.value)
  } else {
    return false
  }
  await sleep(SETTLE_MS)
  return readValue(field) === option
}

/** Types the query, waits for suggestions, and picks the single one that equals `want` exactly. */
export async function writeLocation(field: AshbyField, query: string, want: string): Promise<boolean> {
  if (field.control.kind !== 'combobox') return false
  const input = field.control.element
  input.focus()
  setNativeValue(input, query)
  const wanted = normalizeText(want)
  const listOptions = () => {
    const listId = input.getAttribute('aria-controls')
    const list = listId ? document.getElementById(listId) : null
    return [...(list ?? document).querySelectorAll<HTMLElement>('[role=option]')]
  }
  const matches = await waitFor(() => {
    const found = listOptions().filter((option) => normalizeText(textOf(option)) === wanted)
    return found.length > 0 ? found : null
  }, OPTION_WAIT_MS)
  if (!matches || matches.length !== 1) {
    // Leave the field empty rather than with a half-typed query.
    setNativeValue(input, '')
    input.blur()
    return false
  }
  matches[0].click()
  await sleep(SETTLE_MS)
  return normalizeText(readValue(field)) === wanted
}

/** Attaches the file like a drop would, then waits for Ashby to show it as uploaded. */
export async function writeFile(field: AshbyField, file: File): Promise<boolean> {
  if (field.control.kind !== 'file') return false
  const transfer = new DataTransfer()
  transfer.items.add(file)
  field.control.element.files = transfer.files
  field.control.element.dispatchEvent(new Event('change', { bubbles: true }))
  const shown = await waitFor(() => (field.container.textContent ?? '').includes(file.name), UPLOAD_WAIT_MS)
  return shown !== null
}
