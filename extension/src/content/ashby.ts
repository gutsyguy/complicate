// Ashby's application form (jobs.ashbyhq.com). Selectors use Ashby's stable `ashby-application-form-*`
// class names, observed on live forms; the hashed CSS-module classes are only used for the required marker.
import type { Adapter, LocationAnswer } from './adapter'
import {
  type AdapterField,
  ATTACHED,
  attachFile,
  describeControl,
  findControl,
  isControlVisible,
  isVisible,
  readCommonValue,
  textOf,
  writeComboboxLocation,
  writeOption as writeCommonOption,
  writeText as writeCommonText,
} from './controls'
import type { SystemField } from './dictionary'
import * as jobPosting from './jobPosting'

export const ASHBY_HOST = 'jobs.ashbyhq.com'
const FORM_CONTAINER = '.ashby-application-form-container'
const QUESTION_TITLE = '.ashby-application-form-question-title'
/** A question's container: a field entry, or the fieldset of a radio or checkbox group. */
const FIELD_CONTAINER = '.ashby-application-form-field-entry, fieldset'
const YES_NO_OPTION = '.ashby-application-form-input-yesno-option'
const SUBMIT_BUTTON = '.ashby-application-form-submit-button'
const REQUIRED_LABEL_CLASS = /(^|\s)_required_/

/** Ashby's built-in fields, by the label's `for` id. */
const SYSTEM_FIELDS: Record<string, SystemField> = {
  _systemfield_name: 'fullName',
  _systemfield_email: 'email',
  _systemfield_location: 'location',
  _systemfield_resume: 'resume',
  _systemfield_eeoc_gender: 'gender',
  _systemfield_eeoc_race: 'ethnicity',
  _systemfield_eeoc_veteran_status: 'veteran',
  _systemfield_eeoc_disability_status: 'disability',
}

// ---- Detection and extraction ----

function detect(): boolean {
  return location.hostname === ASHBY_HOST && document.querySelector(FORM_CONTAINER) !== null
}

/** Every visible question on the form, in page order. Ashby can split a form into several containers (the EEO questions have their own). */
function extract(): AdapterField[] {
  const fields: AdapterField[] = []
  for (const title of document.querySelectorAll<HTMLLabelElement>(`${FORM_CONTAINER} ${QUESTION_TITLE}`)) {
    const container = title.closest<HTMLElement>(FIELD_CONTAINER)
    const key = title.htmlFor || title.getAttribute('for') || ''
    if (!container || key === '' || !isVisible(container)) continue
    const control = findControl(container, YES_NO_OPTION)
    if (!isControlVisible(control)) continue
    fields.push({
      key,
      label: textOf(title),
      required: REQUIRED_LABEL_CLASS.test(title.className),
      system: SYSTEM_FIELDS[key],
      container,
      control,
      ...describeControl(control),
    })
  }
  return fields
}

function questionOf(element: Element): { key: string; container: HTMLElement } | null {
  const container = element.closest<HTMLElement>(FIELD_CONTAINER)
  const title = container?.querySelector<HTMLLabelElement>(QUESTION_TITLE)
  return container && title?.htmlFor ? { key: title.htmlFor, container } : null
}

// ---- Submission ----

/** Ashby replaces the form with this once a submission is accepted. Verify on a live dry run. */
const SUCCESS_CONTAINER = '.ashby-application-form-success-container'

function formPresent(): boolean {
  return document.querySelector(FORM_CONTAINER) !== null
}

/** Ashby's own success view: the form is gone and the confirmation is showing. */
function submissionConfirmed(): boolean {
  return !formPresent() && document.querySelector(SUCCESS_CONTAINER) !== null
}

// ---- Reading and writing values ----

function readValue(field: AdapterField): string {
  const { control } = field
  if (control.kind === 'file') {
    // Ashby swaps "Upload File" for the file name and a "Replace" button once a file is attached.
    return control.element?.files?.length || [...field.container.querySelectorAll('button')].some((b) => /^replace$/i.test(textOf(b)))
      ? ATTACHED
      : ''
  }
  return readCommonValue(control) ?? ''
}


export const ashby: Adapter = {
  ats: 'ashby',
  submitSelector: SUBMIT_BUTTON,
  detect,
  extract,
  questionOf,
  readValue,
  writeText: (field, value) => writeCommonText(field, value, readValue),
  writeOption: (field, option) => writeCommonOption(field, option, readValue, SUBMIT_BUTTON),
  // Ashby has no lazily loaded dropdowns.
  writeChoice: async () => false,
  writeLocation: (field, { query, want }: LocationAnswer) => writeComboboxLocation(field, query, want, readValue),
  // Ashby shows the attached file's name once it has it.
  writeFile: (field, file) => attachFile(field, file),
  formPresent,
  submissionConfirmed,
  jobInfo: jobPosting.jobInfo,
  jobCountry: jobPosting.jobCountry,
  jobIdHint: jobPosting.jobIdHint,
}
