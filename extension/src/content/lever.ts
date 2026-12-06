// Lever's application form (jobs.lever.co/{company}/{id}/apply). Selectors come from live forms recorded in
// e2e/fixtures/lever.har.zip: each question is an `li.application-question` holding plain inputs named after the
// field (`name`, `urls[LinkedIn]`, `cards[...][field0]`), so a question's key is its first input's name.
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
  setNativeValue,
  SETTLE_MS,
  sleep,
  textOf,
  waitFor,
  writeOption as writeCommonOption,
  writeText as writeCommonText,
} from './controls'
import { resolveCountry } from './countries'
import type { SystemField } from './dictionary'
import * as jobPosting from './jobPosting'

const FORM = '#application-form'
const QUESTION = 'li.application-question'
const LABEL = '.application-label'
/** Custom questions keep their wording in `.text`, beside any description. */
const LABEL_TEXT = '.application-label .text'
const NAMED_INPUT = 'input[name]:not([type=hidden]), select[name], textarea[name]'
/** The visible button only opens hCaptcha; the hidden one is what finally submits the form. */
const SUBMIT_BUTTON = '#btn-submit, #hcaptchaSubmitBtn'
const LOCATION_NAME = 'location'
const LOCATION_SUGGESTION = '.dropdown-location'
const SELECTED_LOCATION = 'input[name=selectedLocation]'
const RESUME_FILENAME = '.filename'
const RESUME_PARSING = '.resume-upload-working'
const TITLE_COMPANY = /^(.+?) - /
const JOB_TITLE = '.posting-headline h2, .posting-header h2'

/** Lever's built-in fields, by input name. */
const SYSTEM_FIELDS: Record<string, SystemField> = {
  resume: 'resume',
  name: 'fullName',
  email: 'email',
  phone: 'phone',
  org: 'currentCompany',
  [LOCATION_NAME]: 'location',
  'urls[LinkedIn]': 'linkedinUrl',
  'urls[GitHub]': 'githubUrl',
  'urls[Portfolio]': 'websiteUrl',
  'eeo[gender]': 'gender',
  'eeo[race]': 'ethnicity',
  'eeo[veteran]': 'veteran',
  'eeo[disability]': 'disability',
}

// ---- Detection and extraction ----

function detect(): boolean {
  return atsOfHost(location.hostname) === 'lever' && document.querySelector(FORM) !== null
}

const keyOf = (question: Element) => question.querySelector<HTMLInputElement>(NAMED_INPUT)?.name ?? ''

function extract(): AdapterField[] {
  const fields: AdapterField[] = []
  for (const question of document.querySelectorAll<HTMLElement>(`${FORM} ${QUESTION}`)) {
    const key = keyOf(question)
    if (key === '' || !isVisible(question)) continue
    let control: Control = findControl(question)
    // Location is a text input with Lever's own suggestion list: it is typed into and a suggestion picked.
    if (key === LOCATION_NAME && control.kind === 'text' && control.element instanceof HTMLInputElement) {
      control = { kind: 'combobox', element: control.element }
    }
    if (!isControlVisible(control)) continue
    const label = question.querySelector(LABEL_TEXT) ?? question.querySelector(LABEL)
    fields.push({
      key,
      label: textOf(label),
      required: question.querySelector(`${LABEL} .required`) !== null || question.querySelector('[required]') !== null,
      system: SYSTEM_FIELDS[key],
      container: question,
      control,
      ...describeControl(control),
    })
  }
  return fields
}

function questionOf(element: Element): { key: string; container: HTMLElement } | null {
  const question = element.closest<HTMLElement>(QUESTION)
  const key = question?.closest(FORM) ? keyOf(question) : ''
  return question && key ? { key, container: question } : null
}

// ---- Job details ----

/** The posting's JSON-LD (on the posting tab), else what the apply page shows: its title and the company. */
function jobInfo() {
  const posting = jobPosting.jobInfo()
  if (posting.role) return posting
  return {
    ...posting,
    company: TITLE_COMPANY.exec(document.title)?.[1]?.trim() ?? '',
    role: textOf(document.querySelector(JOB_TITLE)),
  }
}

// ---- Reading values ----

function readValue(field: AdapterField): string {
  const { control, container } = field
  if (control.kind === 'file') {
    // Lever shows the attached file's name beside the upload button.
    return control.element?.files?.length || textOf(container.querySelector(RESUME_FILENAME)) ? ATTACHED : ''
  }
  return readCommonValue(control) ?? ''
}

// ---- Writing values ----

/**
 * Types the city and picks Lever's one suggestion for that city in the profile's country. Lever words places its
 * own way ("San Francisco, CA, USA"), so the city and country are compared, not the whole text. Anything but
 * exactly one such suggestion leaves the field empty.
 */
async function writeLocation(field: AdapterField, { query, city, countryCode }: LocationAnswer): Promise<boolean> {
  if (field.control.kind !== 'combobox' || !countryCode) return false
  const input = field.control.element
  const matchesProfile = (suggestion: Element) => {
    const parts = textOf(suggestion).split(',').map((part) => part.trim())
    return parts.length > 1 && normalizeText(parts[0]) === normalizeText(city) && resolveCountry(parts[parts.length - 1]) === countryCode
  }
  input.focus()
  setNativeValue(input, query)
  // Lever searches on a keystroke (debounced), not on `input`; any key but the arrows and Enter starts it.
  input.dispatchEvent(new KeyboardEvent('keydown', { key: query.slice(-1), bubbles: true, cancelable: true }))
  const suggestions = await waitFor(() => {
    const found = [...field.container.querySelectorAll<HTMLElement>(LOCATION_SUGGESTION)]
    return found.length > 0 ? found : null
  }, OPTION_WAIT_MS)
  const matches = (suggestions ?? []).filter(matchesProfile)
  if (matches.length !== 1) {
    // Leave the field empty rather than with a half-typed query.
    setNativeValue(input, '')
    input.blur()
    return false
  }
  const wanted = textOf(matches[0])
  // Lever takes a suggestion on mousedown (a click alone does nothing), then fills its hidden selectedLocation.
  matches[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
  await sleep(SETTLE_MS)
  const selected = field.container.querySelector<HTMLInputElement>(SELECTED_LOCATION)?.value ?? ''
  return readValue(field) === wanted && selected !== ''
}

/** Lever shows the file's name at once, then reads the resume (it may prefill other fields): both must be done. */
function resumeTakenIn(field: AdapterField, file: File): boolean {
  const parsing = field.container.querySelector(RESUME_PARSING)
  return textOf(field.container.querySelector(RESUME_FILENAME)).includes(file.name) && !(parsing && isVisible(parsing))
}

export const lever: Adapter = {
  ats: 'lever',
  submitSelector: SUBMIT_BUTTON,
  detect,
  extract,
  questionOf,
  readValue,
  writeText: (field, value) => writeCommonText(field, value, readValue),
  writeOption: (field, option) => writeCommonOption(field, option, readValue, SUBMIT_BUTTON),
  // Lever uses native selects; nothing loads its options lazily.
  writeChoice: async () => false,
  writeLocation,
  writeFile: (field, file) => attachFile(field, file, () => resumeTakenIn(field, file)),
  formPresent: () => document.querySelector(FORM) !== null,
  confirmationPath: /\/thanks\/?$/,
  jobInfo,
  jobCountry: jobPosting.jobCountry,
  jobIdHint: jobPosting.jobIdHint,
}
