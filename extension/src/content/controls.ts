// Form controls shared by every site adapter: finding a question's control, reading it, and writing it the way
// a user would. Site-specific controls (Ashby's file dropzone, Greenhouse's react-select) live in their adapter.
import { normalizeText } from '../shared/normalize'
import type { FieldInfo, FieldKind } from './matcher'

const TEXT_INPUT_TYPES = new Set(['text', 'email', 'tel', 'url', 'number', ''])
const MIN_VISIBLE_SIZE_PX = 2
/** How long a list of options or suggestions may take to appear. */
export const OPTION_WAIT_MS = 5_000
/** How long a site may take to take in an attached file. */
export const UPLOAD_WAIT_MS = 15_000
/** What `readValue` returns for a file question with a file attached. */
export const ATTACHED = 'attached'
const POLL_MS = 100
/** How long a written value must survive (React re-renders, a site's draft save) before it counts. */
export const SETTLE_MS = 300

export type Control =
  | { kind: 'text'; element: HTMLInputElement | HTMLTextAreaElement }
  | { kind: 'select'; element: HTMLSelectElement }
  | { kind: 'combobox'; element: HTMLInputElement }
  /** A single-select whose options exist only while its menu is open (Greenhouse's react-select). */
  | { kind: 'dropdown'; element: HTMLInputElement }
  | { kind: 'yesno'; buttons: HTMLButtonElement[] }
  | { kind: 'radio' | 'checkbox'; inputs: HTMLInputElement[] }
  /** `element` is null once the site has taken the file and shows only its name (Greenhouse uploads it at once). */
  | { kind: 'file'; element: HTMLInputElement | null }
  | { kind: 'unsupported' }

/** One question on a form, as every adapter describes it. */
export interface AdapterField extends FieldInfo {
  required: boolean
  container: HTMLElement
  control: Control
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function waitFor<T>(probe: () => T | null | undefined, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() >= deadline) return null
    await sleep(POLL_MS)
  }
}

export const textOf = (element: Element | null | undefined) => element?.textContent?.trim() ?? ''
const optionLabel = (input: HTMLInputElement) => textOf(input.labels?.[0])

// ---- Finding controls ----

/** Hidden, zero-size and off-page elements are skipped, so honeypot fields are never filled. */
export function isVisible(element: Element): boolean {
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
export function isControlVisible(control: Control): boolean {
  switch (control.kind) {
    case 'text':
    case 'select':
    case 'combobox':
    case 'dropdown':
      return control.element.type !== 'hidden' && isVisible(control.element)
    case 'yesno':
      return control.buttons.some(isVisible)
    default:
      return true
  }
}

/** The control inside a question's container. `yesNoSelector` names a site's yes/no button pair, if it has one. */
export function findControl(container: HTMLElement, yesNoSelector?: string): Control {
  const file = container.querySelector<HTMLInputElement>('input[type=file]')
  if (file) return { kind: 'file', element: file }
  const yesNo = yesNoSelector ? [...container.querySelectorAll<HTMLButtonElement>(yesNoSelector)] : []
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

export function describeControl(control: Control): { kind: FieldKind; options: string[]; multiple: boolean } {
  switch (control.kind) {
    case 'text':
      return { kind: control.element instanceof HTMLTextAreaElement ? 'textarea' : 'text', options: [], multiple: false }
    case 'select':
      return { kind: 'select', options: [...control.element.options].filter((o) => o.value !== '').map((o) => o.text.trim()), multiple: control.element.multiple }
    case 'combobox':
      return { kind: 'combobox', options: [], multiple: false }
    case 'dropdown':
      return { kind: 'dropdown', options: [], multiple: false }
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

// ---- Reading ----

/** The current value of every control that reads the same on all sites; null for file and dropdown controls. */
export function readCommonValue(control: Control): string | null {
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
    case 'unsupported':
      return ''
    case 'file':
    case 'dropdown':
      return null
  }
}

// ---- Writing ----

/** Sets a value the way typing would, so React-controlled inputs keep it (native setter, then events). */
export function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const prototype = Object.getPrototypeOf(element) as object
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  if (setter) setter.call(element, value)
  else element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

/** Clicks only elements inside the question's own container, never the form's submit control. */
export function safeClick(field: AdapterField, element: HTMLElement, submitSelector: string) {
  if (!field.container.contains(element) || element.closest(submitSelector)) return
  element.click()
}

type ReadValue = (field: AdapterField) => string

/**
 * Types `value` and keeps it only if the field still holds it afterwards. `isSame` lets a site that reformats
 * what is typed (a phone number's spacing) accept its own layout of the same value.
 */
export async function writeText(
  field: AdapterField,
  value: string,
  readValue: ReadValue,
  isSame: (written: string, read: string) => boolean = (written, read) => read === written,
): Promise<boolean> {
  if (field.control.kind !== 'text') return false
  const input = field.control.element
  setNativeValue(input, value)
  input.dispatchEvent(new Event('blur', { bubbles: true }))
  await sleep(SETTLE_MS)
  if (isSame(value.trim(), readValue(field))) return true
  // Don't leave a cut-off or altered answer behind: the field is flagged empty instead.
  setNativeValue(input, '')
  return false
}

export async function writeOption(field: AdapterField, option: string, readValue: ReadValue, submitSelector: string): Promise<boolean> {
  const { control } = field
  if (control.kind === 'yesno') {
    const button = control.buttons.find((candidate) => textOf(candidate) === option)
    if (!button) return false
    safeClick(field, button, submitSelector)
  } else if (control.kind === 'radio') {
    const input = control.inputs.find((candidate) => optionLabel(candidate) === option)
    if (!input) return false
    safeClick(field, input, submitSelector)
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

/** The `[role=option]` elements of a combobox's open list (its `aria-controls` list, else the whole page). */
export function listOptions(input: HTMLInputElement): HTMLElement[] {
  const listId = input.getAttribute('aria-controls')
  const list = listId ? document.getElementById(listId) : null
  return [...(list ?? document).querySelectorAll<HTMLElement>('[role=option]')]
}

/** Types the query, waits for suggestions, and picks the single one that equals `want` exactly. */
export async function writeComboboxLocation(field: AdapterField, query: string, want: string, readValue: ReadValue): Promise<boolean> {
  if (field.control.kind !== 'combobox') return false
  const input = field.control.element
  input.focus()
  setNativeValue(input, query)
  const wanted = normalizeText(want)
  const matches = await waitFor(() => {
    const found = listOptions(input).filter((option) => normalizeText(textOf(option)) === wanted)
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

/**
 * Attaches the file like a drop would, then waits until the site has taken it in: by default, until the question
 * shows the file's name.
 */
export async function attachFile(
  field: AdapterField,
  file: File,
  isDone: () => boolean = () => (field.container.textContent ?? '').includes(file.name),
): Promise<boolean> {
  if (field.control.kind !== 'file' || !field.control.element) return false
  const input = field.control.element
  const transfer = new DataTransfer()
  transfer.items.add(file)
  input.files = transfer.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
  return (await waitFor(isDone, UPLOAD_WAIT_MS)) !== null
}
