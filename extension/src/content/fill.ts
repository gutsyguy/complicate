import type { RecordedResume } from '../../../frontend/src/profileModel'
import { sha256Hex } from '../shared/hash'
import type { FillPayload, FillReport, ReportItem, ResumeResult } from '../shared/messages'
import * as ashby from './ashby'
import { SYSTEM_FIELDS } from './dictionary'
import { type Match, type MatchContext, matchField } from './matcher'

const FLAG_ATTRIBUTE = 'data-complicate-flag'
const FLAG_OUTLINE = '2px solid #d97706'
const FLAG_OUTLINE_OFFSET = '4px'
/** After a fill, newly revealed questions (conditional sections) are filled until the form is quiet this long. */
const WATCH_IDLE_MS = 10_000
/** ...and never longer than this, so profile data can't stay in the page however busy the form is. */
const WATCH_MAX_MS = 60_000
const WATCH_DEBOUNCE_MS = 400
/** A value must still be there this long after the whole pass, or the page undid it. */
const VERIFY_DELAY_MS = 500

const MESSAGES = {
  couldNotSet: 'Could not set this value; fill it in yourself.',
  changedByPage: 'The page changed this value after it was filled; check it.',
  failed: 'Could not fill this field.',
  alreadyAnswered: 'Already answered.',
  userEdited: 'You edited this, so it was left alone.',
  locationNotMatched: 'No single location suggestion matched your city; choose it yourself.',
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
 * The page the last fill ran on (path and query: embedded boards switch jobs with `?ashby_jid=`). Ashby is a
 * single-page app, so the script outlives a job change.
 */
let filledPage: string | null = null
const currentPage = () => location.pathname + location.search
let attached: AttachedResume | null = null
let lastVariantId: string | null = null
let busy = false

const emptyReport = (): FillReport => ({ filled: [], needsAttention: [], skipped: [], resume: 'not_asked' })
const item = (field: ashby.AshbyField, reason?: string): ReportItem => ({ key: field.key, label: field.label, required: field.required, reason })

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

/** While filling, any submit (which the engine never causes) is blocked; Submit is always the user's click. */
function blockSubmit(event: Event) {
  if (event.type === 'submit' || (event.target instanceof Element && event.target.closest(ashby.SUBMIT_BUTTON))) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}

/** Runs one fill pass at a time, with submits blocked while it writes. */
async function exclusive<T>(work: () => Promise<T>): Promise<T> {
  if (busy) throw new FillBusyError()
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

async function write(field: ashby.AshbyField, match: Match, resume: ResumeResult): Promise<string | null> {
  switch (match.type) {
    case 'text':
      return (await ashby.writeText(field, match.value)) ? null : MESSAGES.couldNotSet
    case 'option':
      return (await ashby.writeOption(field, match.option)) ? null : MESSAGES.couldNotSet
    case 'location':
      return (await ashby.writeLocation(field, match.query, match.want)) ? null : MESSAGES.locationNotMatched
    case 'resume':
      if (!resume.ok) return resume.reason
      return (await ashby.writeFile(field, fileFrom(resume))) ? null : MESSAGES.resumeNotAttached
    case 'none':
      return match.reason
  }
}

/** Fills one question if it is empty and nobody else owns it; records the outcome in the report. */
async function fillField(field: ashby.AshbyField, current: Session): Promise<{ field: ashby.AshbyField; expected: string } | null> {
  const { report } = current
  current.seen.add(field.key)
  try {
    if (owners.get(field.key) === 'user') {
      // Still highlighted if the user emptied a required question.
      const needsAnswer = field.required && ashby.readValue(field) === ''
      record(report, needsAnswer ? 'needsAttention' : 'skipped', item(field, MESSAGES.userEdited))
      setFlag(field, needsAnswer)
      return null
    }
    const match = matchField(field, current.context)
    const isResume = match.type === 'resume'
    if (ashby.readValue(field) !== '') {
      if (isResume) report.resume = owners.get(field.key) === 'extension' ? 'attached' : 'already_present'
      record(report, owners.get(field.key) === 'extension' ? 'filled' : 'skipped', item(field, MESSAGES.alreadyAnswered))
      return null
    }
    if (match.type === 'none') {
      record(report, field.required ? 'needsAttention' : 'skipped', item(field, match.reason))
      setFlag(field, field.required)
      return null
    }
    const problem = await write(field, match, current.resume)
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
    return isResume ? null : { field, expected: ashby.readValue(field) }
  } catch {
    record(report, 'needsAttention', item(field, MESSAGES.failed))
    setFlag(field, true)
    return null
  }
}

/** The resume goes first: Ashby may parse it and prefill other fields, which are then left as they are. */
async function fillFields(fields: ashby.AshbyField[], current: Session) {
  const isResumeField = (field: ashby.AshbyField) => field.kind === 'file'
  const ordered = [...fields.filter(isResumeField), ...fields.filter((field) => !isResumeField(field))]
  const written: { field: ashby.AshbyField; expected: string }[] = []
  for (const field of ordered) {
    const result = await fillField(field, current)
    if (result) written.push(result)
  }
  if (written.length === 0) return
  await new Promise((resolve) => setTimeout(resolve, VERIFY_DELAY_MS))
  for (const { field, expected } of written) {
    if (owners.get(field.key) === 'extension' && ashby.readValue(field) !== expected) {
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
    const fresh = ashby.extract().filter((field) => !current.seen.has(field.key))
    if (fresh.length === 0) return
    restartIdle()
    await exclusive(() => fillFields(fresh, current)).catch(() => {})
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
export function trackUserEdits() {
  // The engine's own writes dispatch untrusted events, so only real edits count. A plain click (to read or
  // focus a field) does not: choosing an option fires `change`.
  const onUserInput = (event: Event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    const question = ashby.questionOf(event.target)
    if (!question) return
    owners.set(question.key, 'user')
    setFlag(question, false)
    // The user picked or replaced the file: it is no longer the stored version the extension attached.
    if (attached?.key === question.key) attached = null
  }
  for (const type of ['input', 'change']) document.addEventListener(type, onUserInput, true)
}

export async function runFill(payload: FillPayload): Promise<FillReport> {
  if (busy) throw new FillBusyError()
  endSession()
  clearFlags()
  if (filledPage !== currentPage()) attached = null
  filledPage = currentPage()
  const { resume, ...data } = payload
  lastVariantId = resume.variantId
  const current: Session = {
    context: { data, jobCountry: ashby.jobCountry() },
    resume,
    seen: new Set(),
    report: emptyReport(),
    stopWatching: () => {},
  }
  session = current
  try {
    // Extraction failing (inside) leaves the page untouched.
    await exclusive(() => fillFields(ashby.extract(), current))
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

export function scrollToField(key: string) {
  const field = ashby.extract().find((candidate) => candidate.key === key)
  field?.container.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

/** Re-attaches the resume with freshly downloaded bytes (after a download or attach failure). */
export async function retryResume(download: (variantId: string | null) => Promise<ResumeResult>): Promise<FillReport> {
  if (busy) throw new FillBusyError()
  const report = lastReport ?? emptyReport()
  const field = ashby.extract().find((candidate) => SYSTEM_FIELDS[candidate.key] === 'resume')
  if (!field) return report
  const resume = await download(lastVariantId)
  // The resume question is matched by its key alone, so no profile data is needed for a retry.
  const retry: Session = { context: NO_PROFILE_CONTEXT, resume, seen: new Set(), report, stopWatching: () => {} }
  owners.delete(field.key)
  await exclusive(() => fillFields([field], retry))
  lastReport = report
  return report
}

// ---- Application history (used by content/history.ts) ----

export const isBusy = () => busy

/** True when Complicate filled the form on this page (not an earlier job in the same tab). */
export const hasFilledHere = () => filledPage === currentPage()

function resumeField(fields: ashby.AshbyField[]): HTMLInputElement | null {
  const key = attached?.key ?? Object.keys(SYSTEM_FIELDS).find((candidate) => SYSTEM_FIELDS[candidate] === 'resume')
  const field = fields.find((candidate) => candidate.key === key)
  return field?.control.kind === 'file' ? field.control.element : null
}

/** A cautious answer that needs no hashing: sent first, so a page that unloads at once still leaves a record. */
export function resumeHint(fields: ashby.AshbyField[]): RecordedResume {
  const file = resumeField(fields)?.files?.[0]
  return file ? { match: 'unknown', filename: file.name } : { match: 'none' }
}

/** The resume as sent: `verified` only when the attached bytes hash to the version the extension attached. */
export async function resumeAtSubmit(fields: ashby.AshbyField[]): Promise<RecordedResume> {
  const file = resumeField(fields)?.files?.[0]
  if (!file) return { match: 'none' }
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
