import type { RecordedResume } from '../../../frontend/src/profileModel'
import { sha256Hex } from '../shared/hash'
import type { FillPayload, FillReport, ReportItem, ResumeResult } from '../shared/messages'
import type { Adapter, AdapterField } from './adapter'
import { type Match, type MatchContext, matchField } from './matcher'

const FLAG_ATTRIBUTE = 'data-complicate-flag'
const FLAG_OUTLINE = '2px solid #d97706'
const FLAG_OUTLINE_OFFSET = '4px'
/** After a fill, newly revealed questions (conditional sections) are filled until the form is quiet this long. */
const WATCH_IDLE_MS = 10_000
/** ...and never longer than this, so profile data can't stay in the page however busy the form is. */
const WATCH_MAX_MS = 60_000
const WATCH_DEBOUNCE_MS = 400
/** Keys that change a dropdown's choice (besides typing a character): choosing, and clearing. */
const EDIT_KEYS: ReadonlySet<string> = new Set(['Enter', 'Backspace', 'Delete'])
/** A value must still be there this long after the whole pass, or the page undid it. */
const VERIFY_DELAY_MS = 500

const MESSAGES = {
  couldNotSet: 'Could not set this value; fill it in yourself.',
  changedByPage: 'The page changed this value after it was filled; check it.',
  failed: 'Could not fill this field.',
  alreadyAnswered: 'Already answered.',
  userEdited: 'You edited this, so it was left alone.',
  locationNotMatched: 'No single location suggestion matched your city; choose it yourself.',
  noSingleOption: 'No single option matches your saved answer; choose it yourself.',
  resumeNotAttached: 'The resume did not finish attaching; use Retry.',
} as const

/** Thrown when a fill or retry starts while another is still running. */
export class FillBusyError extends Error {
  name = 'FillBusyError'
}

/** Match data with no profile in it: used for resume retries and to wipe a finished session. */
const NO_PROFILE_CONTEXT: MatchContext = {
  data: { personal: {}, preferences: {}, selfId: {}, eligibility: {}, currentJob: null, latestSchool: null },
  jobCountry: null,
}
const NO_RESUME: ResumeResult = { ok: false, variantId: null, reason: 'The fill session ended; click Fill again.' }

/**
 * Who last set each question, by its stable key (not the DOM node, which React may replace). A question the
 * user has touched is never written again, even if it is emptied or re-rendered.
 */
const owners = new Map<string, 'extension' | 'user'>()

interface Session {
  adapter: Adapter
  context: MatchContext
  resume: ResumeResult
  /** Keys handled in this session, so the watcher only fills questions that newly appeared. */
  seen: Set<string>
  report: FillReport
  stopWatching: () => void
}

/** The stored version the extension attached (metadata only, never the bytes), for application history. */
interface AttachedResume {
  key: string
  variantId: string
  versionId: string
  fileId: string
  filename: string
  sha256: string
}

let session: Session | null = null
let lastReport: FillReport | null = null
/**
 * The page the last fill ran on (path and query: embedded boards switch jobs with `?ashby_jid=`). Job sites can be
 * single-page apps, so the script outlives a job change.
 */
let filledPage: string | null = null
const currentPage = () => location.pathname + location.search
let attached: AttachedResume | null = null
let lastVariantId: string | null = null
let busy = false

const emptyReport = (): FillReport => ({ filled: [], needsAttention: [], skipped: [], resume: 'not_asked' })
const item = (field: AdapterField, reason?: string): ReportItem => ({ key: field.key, label: field.label, required: field.required, reason })

function record(report: FillReport, list: keyof Omit<FillReport, 'resume'>, entry: ReportItem) {
  for (const name of ['filled', 'needsAttention', 'skipped'] as const) {
    report[name] = report[name].filter((existing) => existing.key !== entry.key)
  }
  report[list].push(entry)
}

// ---- Highlighting ----

function unflag(element: HTMLElement) {
  element.removeAttribute(FLAG_ATTRIBUTE)
  element.style.outline = ''
  element.style.outlineOffset = ''
}

function setFlag({ container }: { container: HTMLElement }, flagged: boolean) {
  if (flagged) {
    container.setAttribute(FLAG_ATTRIBUTE, '')
    container.style.outline = FLAG_OUTLINE
    container.style.outlineOffset = FLAG_OUTLINE_OFFSET
  } else if (container.hasAttribute(FLAG_ATTRIBUTE)) {
    unflag(container)
  }
}

function clearFlags() {
  for (const element of document.querySelectorAll<HTMLElement>(`[${FLAG_ATTRIBUTE}]`)) unflag(element)
}

// ---- Submit guard ----

/** Runs one fill pass at a time, with submits blocked while it writes. */
async function exclusive<T>(adapter: Adapter, work: () => Promise<T>): Promise<T> {
  if (busy) throw new FillBusyError()
  // While filling, any submit (which the engine never causes) is blocked; Submit is always the user's click.
  const blockSubmit = (event: Event) => {
    if (event.type === 'submit' || (event.target instanceof Element && event.target.closest(adapter.submitSelector))) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }
  busy = true
  document.addEventListener('submit', blockSubmit, true)
  document.addEventListener('click', blockSubmit, true)
  try {
    return await work()
  } finally {
    document.removeEventListener('submit', blockSubmit, true)
    document.removeEventListener('click', blockSubmit, true)
    busy = false
  }
}

// ---- Filling ----

function fileFrom(resume: Extract<ResumeResult, { ok: true }>): File {
  const binary = atob(resume.base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return new File([bytes], resume.filename, { type: resume.contentType })
}

async function write(adapter: Adapter, field: AdapterField, match: Match, resume: ResumeResult): Promise<string | null> {
  switch (match.type) {
    case 'text':
      return (await adapter.writeText(field, match.value)) ? null : MESSAGES.couldNotSet
    case 'option':
      return (await adapter.writeOption(field, match.option)) ? null : MESSAGES.couldNotSet
    case 'choose':
      return (await adapter.writeChoice(field, match.wanted)) ? null : MESSAGES.noSingleOption
    case 'location':
      return (await adapter.writeLocation(field, match)) ? null : MESSAGES.locationNotMatched
    case 'resume':
      if (!resume.ok) return resume.reason
      return (await adapter.writeFile(field, fileFrom(resume))) ? null : MESSAGES.resumeNotAttached
    case 'none':
      return match.reason
  }
}

/** Fills one question if it is empty and nobody else owns it; records the outcome in the report. */
async function fillField(field: AdapterField, current: Session): Promise<{ field: AdapterField; expected: string } | null> {
  const { report, adapter } = current
  current.seen.add(field.key)
  try {
    if (owners.get(field.key) === 'user') {
      // Still highlighted if the user emptied a required question.
      const needsAnswer = field.required && adapter.readValue(field) === ''
      record(report, needsAnswer ? 'needsAttention' : 'skipped', item(field, MESSAGES.userEdited))
      setFlag(field, needsAnswer)
      return null
    }
    const match = matchField(field, current.context)
    const isResume = match.type === 'resume'
    if (adapter.readValue(field) !== '') {
      if (isResume) report.resume = owners.get(field.key) === 'extension' ? 'attached' : 'already_present'
      record(report, owners.get(field.key) === 'extension' ? 'filled' : 'skipped', item(field, MESSAGES.alreadyAnswered))
      return null
    }
    if (match.type === 'none') {
      record(report, field.required ? 'needsAttention' : 'skipped', item(field, match.reason))
      setFlag(field, field.required)
      return null
    }
    const problem = await write(adapter, field, match, current.resume)
    if (isResume) report.resume = problem ? 'failed' : 'attached'
    if (problem) {
      record(report, 'needsAttention', item(field, problem))
      setFlag(field, true)
      return null
    }
    owners.set(field.key, 'extension')
    if (isResume && current.resume.ok) {
      const { variantId, versionId, fileId, filename, sha256 } = current.resume
      attached = { key: field.key, variantId, versionId, fileId, filename, sha256 }
    }
    record(report, 'filled', item(field))
    setFlag(field, false)
    return isResume ? null : { field, expected: adapter.readValue(field) }
  } catch {
    record(report, 'needsAttention', item(field, MESSAGES.failed))
    setFlag(field, true)
    return null
  }
}

/** The resume goes first: the site may parse it and prefill other fields, which are then left as they are. */
async function fillFields(fields: AdapterField[], current: Session) {
  const isResumeField = (field: AdapterField) => field.kind === 'file'
  const ordered = [...fields.filter(isResumeField), ...fields.filter((field) => !isResumeField(field))]
  const written: { field: AdapterField; expected: string }[] = []
  for (const field of ordered) {
    const result = await fillField(field, current)
    if (result) written.push(result)
  }
  if (written.length === 0) return
  await new Promise((resolve) => setTimeout(resolve, VERIFY_DELAY_MS))
  for (const { field, expected } of written) {
    if (owners.get(field.key) === 'extension' && current.adapter.readValue(field) !== expected) {
      record(current.report, 'needsAttention', item(field, MESSAGES.changedByPage))
      setFlag(field, true)
    }
  }
}

// ---- Watching for new questions ----

function watchForNewFields(current: Session): () => void {
  let debounce: ReturnType<typeof setTimeout> | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  const deadline = setTimeout(endSession, WATCH_MAX_MS)
  const stop = () => {
    observer.disconnect()
    clearTimeout(debounce)
    clearTimeout(idle)
    clearTimeout(deadline)
    removeEventListener('pagehide', endSession)
  }
  const restartIdle = () => {
    clearTimeout(idle)
    idle = setTimeout(endSession, WATCH_IDLE_MS)
  }
  const scan = async () => {
    // Mutations caused by the engine's own writes are ignored: it is busy while writing.
    if (busy || session !== current) return
    const fresh = current.adapter.extract().filter((field) => !current.seen.has(field.key))
    if (fresh.length === 0) return
    restartIdle()
    await exclusive(current.adapter, () => fillFields(fresh, current)).catch(() => {})
  }
  const scheduleScan = () => {
    clearTimeout(debounce)
    debounce = setTimeout(() => void scan(), WATCH_DEBOUNCE_MS)
  }
  const observer = new MutationObserver(scheduleScan)
  // The whole page: new questions can appear in any of the form's containers.
  observer.observe(document.body, { childList: true, subtree: true })
  addEventListener('pagehide', endSession)
  restartIdle()
  // Questions revealed by the fill itself appeared while it was running; pick them up now.
  scheduleScan()
  return stop
}

/** Ends the session and drops the profile data: nothing outlives it except the report (labels only). */
function endSession() {
  if (!session) return
  session.stopWatching()
  // Wiped in place, so no timer or closure still holding the session can reach the data.
  session.context = NO_PROFILE_CONTEXT
  session.resume = NO_RESUME
  session = null
}

// ---- Public API (used by content/index.ts) ----

/** Marks a question as the user's once they type or click in it, and removes its highlight. */
export function trackUserEdits(adapter: Adapter) {
  const markUsers = (question: { key: string; container: HTMLElement }) => {
    owners.set(question.key, 'user')
    setFlag(question, false)
    // The user picked or replaced the file: it is no longer the stored version the extension attached.
    if (attached?.key === question.key) attached = null
  }
  // The engine's own writes dispatch untrusted events, so only real edits count. A plain click (to read or
  // focus a field) does not: choosing an option fires `change`.
  const onUserInput = (event: Event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    const question = adapter.questionOf(event.target)
    if (question) markUsers(question)
  }
  for (const type of ['input', 'change', 'drop']) document.addEventListener(type, onUserInput, true)
  // A site that takes an attached file off the page (Greenhouse) offers a button to remove it: once the user presses
  // any button in that question, the file shown is no longer known to be the one the extension attached.
  document.addEventListener(
    'click',
    (event) => {
      if (!event.isTrusted || !(event.target instanceof Element) || !event.target.closest('button')) return
      const question = adapter.questionOf(event.target)
      // Where the file input is still on the page, a replaced file is caught by its `change` instead.
      if (attached && question?.key === attached.key && !question.container.querySelector('input[type=file]')) attached = null
    },
    true,
  )
  // Dropdowns whose options exist only while open fire neither event when the user picks one: picking an option
  // or typing into one makes the question the user's. Opening one, or moving through the form with Tab or the
  // arrow keys, does not.
  const isEditGesture = (event: Event, target: Element) =>
    event instanceof KeyboardEvent ? event.key.length === 1 || EDIT_KEYS.has(event.key) : target.closest('[role=option]') !== null
  const onDropdownGesture = (event: Event) => {
    if (!event.isTrusted || !(event.target instanceof Element) || !isEditGesture(event, event.target)) return
    const question = adapter.questionOf(event.target)
    // Cheap check first: only questions with a combobox can hold a dropdown (extract reads the whole form).
    if (!question?.container.querySelector('[role=combobox]')) return
    if (adapter.extract().some((field) => field.key === question.key && field.kind === 'dropdown')) markUsers(question)
  }
  for (const type of ['mousedown', 'keydown']) document.addEventListener(type, onDropdownGesture, true)
}

export async function runFill(adapter: Adapter, payload: FillPayload): Promise<FillReport> {
  if (busy) throw new FillBusyError()
  endSession()
  clearFlags()
  if (filledPage !== currentPage()) attached = null
  filledPage = currentPage()
  const { resume, ...data } = payload
  lastVariantId = resume.variantId
  const current: Session = {
    adapter,
    context: { data, jobCountry: adapter.jobCountry() },
    resume,
    seen: new Set(),
    report: emptyReport(),
    stopWatching: () => {},
  }
  session = current
  try {
    // Extraction failing (inside) leaves the page untouched.
    await exclusive(adapter, () => fillFields(adapter.extract(), current))
  } catch (err) {
    endSession()
    throw err
  }
  current.stopWatching = watchForNewFields(current)
  lastReport = current.report
  return current.report
}

export function getReport(): FillReport | null {
  return lastReport
}

export function scrollToField(adapter: Adapter, key: string) {
  const field = adapter.extract().find((candidate) => candidate.key === key)
  field?.container.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

/** Re-attaches the resume with freshly downloaded bytes (after a download or attach failure). */
export async function retryResume(adapter: Adapter, download: (variantId: string | null) => Promise<ResumeResult>): Promise<FillReport> {
  if (busy) throw new FillBusyError()
  const report = lastReport ?? emptyReport()
  const field = adapter.extract().find((candidate) => candidate.system === 'resume')
  if (!field) return report
  const resume = await download(lastVariantId)
  // The resume question is matched by its system role alone, so no profile data is needed for a retry.
  const retry: Session = { adapter, context: NO_PROFILE_CONTEXT, resume, seen: new Set(), report, stopWatching: () => {} }
  owners.delete(field.key)
  await exclusive(adapter, () => fillFields([field], retry))
  lastReport = report
  return report
}

// ---- Application history (used by content/history.ts) ----

export const isBusy = () => busy

/** True when Complicate filled the form on this page (not an earlier job in the same tab). */
export const hasFilledHere = () => filledPage === currentPage()

function resumeField(fields: AdapterField[]): AdapterField | null {
  const field = attached ? fields.find((candidate) => candidate.key === attached?.key) : fields.find((candidate) => candidate.system === 'resume')
  return field?.control.kind === 'file' ? field : null
}

const fileIn = (field: AdapterField | null) => (field?.control.kind === 'file' ? field.control.element?.files?.[0] : undefined)

/**
 * For a site that takes the file as soon as it is attached and shows only its name (Greenhouse): the file the
 * extension attached is still the one shown. Any real edit of the question clears `attached` (trackUserEdits).
 */
function attachedStillShown(adapter: Adapter, field: AdapterField): boolean {
  if (attached?.key !== field.key || adapter.readValue(field) === '') return false
  // The name must be shown whole: "my-ada-resume.pdf" is not "ada-resume.pdf".
  const filename = attached.filename
  return [...field.container.querySelectorAll('*')].some((element) => element.childElementCount === 0 && element.textContent?.trim() === filename)
}

/** A cautious answer that needs no hashing: sent first, so a page that unloads at once still leaves a record. */
export function resumeHint(adapter: Adapter, fields: AdapterField[]): RecordedResume {
  const field = resumeField(fields)
  const file = fileIn(field)
  if (file) return { match: 'unknown', filename: file.name }
  return field && adapter.readValue(field) !== '' ? { match: 'unknown', filename: '' } : { match: 'none' }
}

/**
 * The resume as sent: `verified` only for the version the extension attached, when its bytes still hash to it
 * (or, where the site no longer holds the file in the page, when the attached file is still the one shown).
 */
export async function resumeAtSubmit(adapter: Adapter, fields: AdapterField[]): Promise<RecordedResume> {
  const field = resumeField(fields)
  const file = fileIn(field)
  if (!file) {
    if (!field || adapter.readValue(field) === '') return { match: 'none' }
    if (attached && attachedStillShown(adapter, field)) {
      const { variantId, versionId, fileId, filename, sha256 } = attached
      return { match: 'verified', variantId, versionId, fileId, filename, sha256 }
    }
    return { match: 'unknown', filename: '' }
  }
  try {
    if (attached && (await sha256Hex(await file.arrayBuffer())) === attached.sha256) {
      const { variantId, versionId, fileId, filename, sha256 } = attached
      return { match: 'verified', variantId, versionId, fileId, filename, sha256 }
    }
  } catch {
    // Unreadable file: recorded as unknown below.
  }
  return { match: 'unknown', filename: file.name }
}
