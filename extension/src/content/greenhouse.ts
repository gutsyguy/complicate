// Greenhouse's application form (job-boards.greenhouse.io, which boards.greenhouse.io and its embeds now
// redirect to). Selectors come from live forms recorded in e2e/fixtures/greenhouse.har.zip: questions are
// labelled react-select dropdowns, text inputs, file-upload groups and checkbox groups inside `#application-form`.
import { atsOfHost } from '../shared/allowlist'
import { normalizeText } from '../shared/normalize'
import type { Adapter, LocationAnswer } from './adapter'
import {
  type AdapterField,
  ATTACHED,
  attachFile,
  type Control,
  describeControl,
  findControl,
  isControlVisible,
  isVisible,
  OPTION_WAIT_MS,
  readCommonValue,
  safeClick,
  setNativeValue,
  SETTLE_MS,
  sleep,
  textOf,
  waitFor,
  writeOption as writeCommonOption,
  writeText as writeCommonText,
} from './controls'
import type { SystemField } from './dictionary'
import { htmlToText, type JobInfo } from './jobPosting'
import { pickOption } from './matcher'

const FORM = '#application-form'
/** One question each: a react-select, a text input or a file upload... */
const FIELD_CONTAINER = '.select__container, .input-wrapper, .file-upload[role=group]'
/** ...or a checkbox, or a fieldset of checkboxes or radios. */
const QUESTION_CONTAINER = `${FIELD_CONTAINER}, .checkbox, fieldset`
const SELECT_CONTROL = '.select__control'
const MENU_OPTION = '[role=option]'
const SUBMIT_BUTTON = '.application--submit button'
const UPLOAD_LABEL_PREFIX = 'upload-label-'
const SINGLE_VALUE = '.select__single-value'
const MENU_LOADING = '.select__menu-notice--loading'
const MENU_EMPTY = '.select__menu-notice--no-options'
/** The location question is a react-select fed by a place search: it is typed into, like a combobox. */
const LOCATION_KEY = 'candidate-location'
const TITLE_COMPANY = /^Job Application for .+ at (.+)$/
const JOB_TITLE = '.job__title h1, .job__header h1'
const JOB_DESCRIPTION = '.job__description'
/** Options count as loaded once the list is unchanged across this many polls. */
const STABLE_POLLS = 3

/** Greenhouse's built-in fields, by input id (the EEOC block keeps its ids; newer demographic questions don't). */
const SYSTEM_FIELDS: Record<string, SystemField> = {
  first_name: 'firstName',
  last_name: 'lastName',
  email: 'email',
  phone: 'phone',
  resume: 'resume',
  [LOCATION_KEY]: 'location',
  gender: 'gender',
  race: 'ethnicity',
  hispanic_ethnicity: 'hispanic',
  veteran_status: 'veteran',
  disability_status: 'disability',
}

// ---- Detection and extraction ----

function detect(): boolean {
  return atsOfHost(location.hostname) === 'greenhouse' && document.querySelector(FORM) !== null
}

/** A question's stable key and label text, or null for a container that isn't a question. */
function describeContainer(container: HTMLElement): { key: string; label: string; labelElement: Element | null } | null {
  if (container.matches('.file-upload')) {
    const labelId = container.getAttribute('aria-labelledby') ?? ''
    const labelElement = document.getElementById(labelId)
    // The file input itself is replaced once a file is attached, so the key comes from the group's label id.
    return labelId.startsWith(UPLOAD_LABEL_PREFIX) ? { key: labelId.slice(UPLOAD_LABEL_PREFIX.length), label: textOf(labelElement), labelElement } : null
  }
  if (container.matches('fieldset')) {
    const legend = container.querySelector('legend')
    const key = container.id || container.querySelector('input')?.name || ''
    return key ? { key, label: textOf(legend), labelElement: legend } : null
  }
  if (container.matches('.checkbox')) {
    const labelElement = container.querySelector('label')
    return container.id ? { key: container.id, label: textOf(labelElement), labelElement } : null
  }
  const labelElement = container.querySelector<HTMLLabelElement>(':scope > label[for]')
  return labelElement?.htmlFor ? { key: labelElement.htmlFor, label: textOf(labelElement), labelElement } : null
}

const isRequired = (container: HTMLElement, labelElement: Element | null) =>
  container.getAttribute('aria-required') === 'true' ||
  container.querySelector('[aria-required="true"], [required]') !== null ||
  textOf(labelElement).endsWith('*')

/**
 * A fieldset is one question only when it groups plain checkboxes or radios; one that wraps other questions (the
 * phone number with its country picker) is just layout, and the questions inside it count on their own.
 */
const isChoiceGroup = (element: Element | null | undefined) => !!element && !element.querySelector(FIELD_CONTAINER)

function questionContainers(form: Element): HTMLElement[] {
  return [...form.querySelectorAll<HTMLElement>(QUESTION_CONTAINER)].filter((container) =>
    container.matches('fieldset') ? isChoiceGroup(container) : !(container.matches('.checkbox') && isChoiceGroup(container.closest('fieldset'))),
  )
}

/**
 * A labelled question's control is the element its label names: a question can hold other widgets (the phone
 * number holds a country picker with its own search box). Groups and uploads fall back to the generic search.
 */
function controlOf(container: HTMLElement, key: string): Control {
  const target = container.matches('.select__container, .input-wrapper') ? document.getElementById(key) : null
  if (target instanceof HTMLInputElement && target.getAttribute('role') === 'combobox') return { kind: 'combobox', element: target }
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return { kind: 'text', element: target }
  return findControl(container)
}

function extract(): AdapterField[] {
  const form = document.querySelector(FORM)
  if (!form) return []
  const fields: AdapterField[] = []
  for (const container of questionContainers(form)) {
    const described = describeContainer(container)
    if (!described || !isVisible(container)) continue
    let control = controlOf(container, described.key)
    // Every react-select except the place search is a dropdown whose options load when it opens.
    if (control.kind === 'combobox' && described.key !== LOCATION_KEY) control = { kind: 'dropdown', element: control.element }
    if (!isControlVisible(control)) continue
    const system = SYSTEM_FIELDS[described.key]
    // An attached file replaces the upload's input with the file's name: it is still the same question.
    if (control.kind === 'unsupported' && container.matches('.file-upload')) control = { kind: 'file', element: null }
    fields.push({
      key: described.key,
      label: described.label,
      required: isRequired(container, described.labelElement),
      system,
      container,
      control,
      ...describeControl(control),
    })
  }
  return fields
}

function questionOf(element: Element): { key: string; container: HTMLElement } | null {
  const form = element.closest(FORM)
  if (!form) return null
  const container = questionContainers(form).find((candidate) => candidate.contains(element))
  const described = container ? describeContainer(container) : null
  return container && described ? { key: described.key, container } : null
}

// ---- Job details ----

function jobInfo(): JobInfo {
  const description = document.querySelector(JOB_DESCRIPTION)
  return {
    company: TITLE_COMPANY.exec(document.title)?.[1]?.trim() ?? '',
    role: textOf(document.querySelector(JOB_TITLE)),
    description: description ? htmlToText(description.innerHTML) : '',
    jobIdHint: null,
  }
}

// ---- Reading values ----

function readValue(field: AdapterField): string {
  const { control, container } = field
  if (control.kind === 'dropdown' || control.kind === 'combobox') {
    // react-select shows the choice beside an emptied input; the placeholder is not a value.
    return textOf(container.querySelector(SINGLE_VALUE))
  }
  if (control.kind === 'file') {
    // Once attached, Greenhouse shows the file's name with a button to remove it, in place of "Attach".
    const removable = [...container.querySelectorAll('button')].some((button) => /remove/i.test(`${textOf(button)} ${button.getAttribute('aria-label') ?? ''}`))
    return control.element?.files?.length || removable ? ATTACHED : ''
  }
  return readCommonValue(control) ?? ''
}

// ---- Writing values ----

const digitsOf = (text: string) => text.replace(/\D/g, '')
const sameDigits = (written: string, read: string) => digitsOf(read) !== '' && digitsOf(read) === digitsOf(written)

/** The open menu's options (rendered inside the question) once they stop changing; empty when there are none. */
async function settledOptions(container: HTMLElement): Promise<HTMLElement[]> {
  let previous = ''
  let stableFor = 0
  const settled = await waitFor(() => {
    if (container.querySelector(MENU_EMPTY)) return { options: [] }
    if (container.querySelector(MENU_LOADING)) return null
    const options = [...container.querySelectorAll<HTMLElement>(MENU_OPTION)]
    const signature = options.map((option) => textOf(option)).join('\n')
    stableFor = options.length > 0 && signature === previous ? stableFor + 1 : 0
    previous = signature
    return stableFor >= STABLE_POLLS ? { options } : null
  }, OPTION_WAIT_MS)
  return settled?.options ?? []
}

/**
 * Opens a react-select the way a click does. A lone keystroke or focus does not open it, and the job's tab is in
 * the background while the popup has focus.
 */
function openMenu(field: AdapterField) {
  const control = field.container.querySelector<HTMLElement>(SELECT_CONTROL)
  if (!control) return
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    const EventType = type.startsWith('pointer') ? PointerEvent : MouseEvent
    control.dispatchEvent(new EventType(type, { button: 0, bubbles: true, cancelable: true }))
  }
}

/** Closes the menu without choosing (Escape, never Enter: Enter could submit the form) and clears typed text. */
function closeMenu(input: HTMLInputElement, typed: boolean) {
  if (typed) setNativeValue(input, '')
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  input.blur()
}

/**
 * Opens the menu (typing `query` first, for lists that only show matches for typed text), clicks the option
 * `pick` returns, and verifies the choice; closes the menu with nothing chosen when `pick` finds none.
 */
async function chooseFromMenu(field: AdapterField, query: string | null, pick: (options: HTMLElement[]) => HTMLElement | null): Promise<boolean> {
  if (field.control.kind !== 'dropdown' && field.control.kind !== 'combobox') return false
  const input = field.control.element
  openMenu(field)
  if (query !== null) setNativeValue(input, query)
  const choice = pick(await settledOptions(field.container))
  if (!choice) {
    closeMenu(input, query !== null)
    return false
  }
  const chosen = normalizeText(textOf(choice))
  safeClick(field, choice, SUBMIT_BUTTON)
  input.blur()
  await sleep(SETTLE_MS)
  return normalizeText(readValue(field)) === chosen
}

/** The one option whose text is in `wanted` (the matcher's exactly-one rule); null when none or several. */
function optionFor(options: HTMLElement[], wanted: readonly string[]): HTMLElement | null {
  const text = pickOption(options.map((option) => textOf(option)), wanted)
  return text === null ? null : (options.find((option) => textOf(option) === text) ?? null)
}

/** Picks the dropdown's one option in `wanted`; a list that shows options only for typed text gets the answer typed. */
async function writeChoice(field: AdapterField, wanted: readonly string[]): Promise<boolean> {
  if (await chooseFromMenu(field, null, (options) => optionFor(options, wanted))) return true
  return wanted.length === 1 && readValue(field) === '' ? chooseFromMenu(field, wanted[0], (options) => optionFor(options, wanted)) : false
}

/** Types the city into the place search and picks the one suggestion that equals the full answer. */
function writeLocation(field: AdapterField, { query, want }: LocationAnswer): Promise<boolean> {
  const wanted = normalizeText(want)
  return chooseFromMenu(field, query, (options) => {
    const matches = options.filter((option) => normalizeText(textOf(option)) === wanted)
    return matches.length === 1 ? matches[0] : null
  })
}


export const greenhouse: Adapter = {
  ats: 'greenhouse',
  submitSelector: SUBMIT_BUTTON,
  detect,
  extract,
  questionOf,
  readValue,
  // The phone field reformats what is typed ("+1 415-555-0100"); the same digits count as the same number.
  writeText: (field, value) =>
    writeCommonText(field, value, readValue, field.system === 'phone' ? sameDigits : undefined),
  writeOption: (field, option) => writeCommonOption(field, option, readValue, SUBMIT_BUTTON),
  writeChoice,
  writeLocation,
  // Greenhouse shows the file's name once its upload is done.
  writeFile: (field, file) => attachFile(field, file),
  formPresent: () => document.querySelector(FORM) !== null,
  confirmationPath: /\/confirmation\/?$/,
  jobInfo,
  // Greenhouse pages carry no structured job data, so legal questions must name their country.
  jobCountry: () => null,
  jobIdHint: () => null,
}
