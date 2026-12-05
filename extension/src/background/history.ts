// Application history (docs/ROADMAP.md, M5): a durable queue of Submit records, synced to Firestore.
// Every record is saved in chrome.storage.local before the page is answered, so a closed tab, a restarted
// service worker or being offline never loses one. Nothing is dropped: ops that keep failing are kept and counted.
import { FirebaseError } from 'firebase/app'
import { doc, getDoc, Timestamp, writeBatch } from 'firebase/firestore/lite'
import {
  type ApplicationJob,
  type ApplicationStatus,
  applicationIdOf,
  applicationsPath,
  attemptsPath,
  JOB_KEY_PART_PATTERN,
  MAX_JOB_URL_LENGTH,
  type RecordedAnswer,
  type RecordedResume,
} from '../../../frontend/src/profileModel'
import type { SubmitSnapshot } from '../shared/messages'
import { sha256Hex } from '../shared/hash'
import { sanitizeJobIdHint, sanitizeSnapshot } from '../shared/historySanitize'
import { UserFacingError } from './errors'
import { currentUser, getServices } from './services'

const QUEUE_KEY = 'historyQueue'
const tabKey = (tabId: number) => `history:${tabId}`
/** About 50 × (20k description + answers) stays well inside chrome.storage.local's 10 MB. */
const MAX_QUEUED_OPS = 50
const FLUSH_OP_TIMEOUT_MS = 15_000
const PREVIOUS_LOOKUP_TIMEOUT_MS = 1_500
const URL_HASH_LENGTH = 16
const ASHBY_JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMBED_JOB_ID_PARAM = 'ashby_jid'
const UNKNOWN_SLUG = 'unknown'
const MAX_SLUG_LENGTH = 100
/**
 * Firestore refusing the data itself: retrying the same write can't help. Anything else (offline, which
 * Firestore Lite reports as `unknown`, timeouts, an expired session) is retried on the next trigger.
 */
const REFUSED_FIREBASE_CODES = new Set(['permission-denied', 'invalid-argument', 'failed-precondition', 'out-of-range', 'already-exists'])

// ---- Job key ----

export interface JobKey {
  applicationId: string
  companySlug: string
  jobId: string
  jobUrl: string
}

const shortHash = async (text: string) => (await sha256Hex(new TextEncoder().encode(text))).slice(0, URL_HASH_LENGTH)

/**
 * One key per job, from the frame's own URL (set by the browser, not the page): the path's job id, then an
 * embed's `ashby_jid`, then the posting's id, then a stable hash of the page, so re-applies still group.
 */
export async function jobKeyFrom(pageUrl: string, jobIdHint: string | null): Promise<JobKey | null> {
  let url: URL
  try {
    url = new URL(pageUrl)
  } catch {
    return null
  }
  const [slugPart = '', pathJobId = ''] = url.pathname.split('/').filter(Boolean)
  const companySlug = slugPart.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, MAX_SLUG_LENGTH) || UNKNOWN_SLUG
  const pageWithoutQuery = url.origin + url.pathname
  const candidates = [
    ASHBY_JOB_ID.test(pathJobId) ? pathJobId.toLowerCase() : null,
    url.searchParams.get(EMBED_JOB_ID_PARAM),
    jobIdHint,
  ]
  const jobId =
    candidates.find((candidate): candidate is string => !!candidate && JOB_KEY_PART_PATTERN.test(candidate)) ??
    (await shortHash(pageWithoutQuery))
  const jobUrl = url.protocol === 'https:' && pageWithoutQuery.length <= MAX_JOB_URL_LENGTH ? pageWithoutQuery : ''
  return { applicationId: applicationIdOf('ashby', companySlug, jobId), companySlug, jobId, jobUrl }
}

// ---- Per-tab state (chrome.storage.session: memory only) ----

/**
 * Set by a successful fill; the attempt is created by the first Submit and reused by re-clicks.
 * `applicationId` is the filled job's key when the form's page was known at fill time (null otherwise).
 */
interface TabHistory {
  uid: string
  applicationId: string | null
  attemptId: string | null
}

/** One promise chain per kind of state, so each read-modify-write runs alone within this service worker. */
function serialQueue(): <T>(work: () => Promise<T>) => Promise<T> {
  let chain: Promise<unknown> = Promise.resolve()
  return <T>(work: () => Promise<T>) => {
    const run = chain.then(work, work)
    chain = run.catch(() => {})
    return run
  }
}
const tabSerial = serialQueue()

async function readTab(tabId: number): Promise<TabHistory | null> {
  const stored: unknown = (await chrome.storage.session.get(tabKey(tabId)))[tabKey(tabId)]
  if (typeof stored !== 'object' || stored === null || typeof (stored as TabHistory).uid !== 'string') return null
  return stored as TabHistory
}

const writeTab = (tabId: number, state: TabHistory) => chrome.storage.session.set({ [tabKey(tabId)]: state })

/** Each fill starts a new attempt: a later Submit on this tab, for this job, is one Complicate filled. */
export async function rememberFill(tabId: number, uid: string, page: { url: string; jobIdHint: string | null } | null) {
  const key = page ? await jobKeyFrom(page.url, sanitizeJobIdHint(page.jobIdHint)) : null
  await tabSerial(() => writeTab(tabId, { uid, applicationId: key?.applicationId ?? null, attemptId: null }))
}

/**
 * The attempt this Submit belongs to: the tab's current one for a re-click, otherwise a new one. Null when the
 * Submit is for a different job than the one filled (a job switch in the same tab).
 */
function claimAttempt(tabId: number, uid: string, applicationId: string): Promise<string | null> {
  return tabSerial(async () => {
    const tab = await readTab(tabId)
    if (!tab || tab.uid !== uid) return null
    if (tab.applicationId !== null && tab.applicationId !== applicationId) return null
    if (tab.attemptId) return tab.attemptId
    const attemptId = crypto.randomUUID()
    await writeTab(tabId, { ...tab, applicationId, attemptId })
    return attemptId
  })
}

export async function forgetHistoryTab(tabId: number) {
  await chrome.storage.session.remove(tabKey(tabId))
}

// ---- Queue (chrome.storage.local: survives restarts) ----

interface QueuedOp {
  uid: string
  applicationId: string
  attemptId: string
  /** The job and the page's answers; null for a confirmation of an attempt that is already saved. */
  record: { job: ApplicationJob; clickedAt: number; resume: RecordedResume; answers: RecordedAnswer[] } | null
  status: ApplicationStatus
  confirmedBy: 'ats' | null
  /** Bumped on every change, so a flush never removes a newer version of the op it wrote. */
  revision: number
  /** Refused by Firestore; kept and counted, retried after the next sign-in. */
  failed?: true
}

const serial = serialQueue()

/** Entries written by an older version of this code, in a shape this one can't write, are left out. */
const isQueuedOp = (value: unknown): value is QueuedOp =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as QueuedOp).uid === 'string' &&
  typeof (value as QueuedOp).attemptId === 'string' &&
  typeof (value as QueuedOp).applicationId === 'string' &&
  typeof (value as QueuedOp).revision === 'number'

async function readQueue(): Promise<QueuedOp[]> {
  const stored: unknown = (await chrome.storage.local.get(QUEUE_KEY))[QUEUE_KEY]
  return Array.isArray(stored) ? stored.filter(isQueuedOp) : []
}

const writeQueue = (queue: QueuedOp[]) => chrome.storage.local.set({ [QUEUE_KEY]: queue })

function updateQueue(change: (queue: QueuedOp[]) => QueuedOp[] | void): Promise<void> {
  return serial(async () => {
    const queue = await readQueue()
    await writeQueue(change(queue) ?? queue)
  })
}

// ---- Messages from the page ----

/** Records (or updates) the attempt for this tab's fill. Resolves once the record is safely queued. */
export async function recordSubmit(tabId: number, pageUrl: string, raw: SubmitSnapshot): Promise<void> {
  const user = await currentUser()
  if (!user) return
  const submit = sanitizeSnapshot(raw)
  const key = await jobKeyFrom(pageUrl, submit.jobIdHint)
  if (!key) return
  // Refused before anything changes, so a full queue never leaves a half-recorded attempt behind.
  if ((await readQueue()).length >= MAX_QUEUED_OPS) throw new QueueFullError()
  // Only after a fill of this job on this tab, and only for the account that filled it.
  const attemptId = await claimAttempt(tabId, user.uid, key.applicationId)
  if (!attemptId) return
  const job: ApplicationJob = {
    ats: 'ashby',
    companySlug: key.companySlug,
    jobId: key.jobId,
    jobUrl: key.jobUrl,
    company: submit.company,
    role: submit.role,
    description: submit.description,
  }
  await updateQueue((queue) => {
    const existing = queue.find((op) => op.attemptId === attemptId)
    if (existing) {
      // A re-click (or the hash-checked resend): the latest answers win; the first click's time stays.
      existing.record = {
        job,
        clickedAt: existing.record?.clickedAt ?? submit.clickedAt,
        resume: submit.resume,
        answers: submit.answers,
      }
      existing.revision += 1
      return
    }
    if (queue.length >= MAX_QUEUED_OPS) throw new QueueFullError()
    queue.push({
      uid: user.uid,
      applicationId: key.applicationId,
      attemptId,
      record: { job, clickedAt: submit.clickedAt, resume: submit.resume, answers: submit.answers },
      status: 'needs_confirmation',
      confirmedBy: null,
      revision: 0,
    })
  })
  void flush()
}

/** Ashby showed its success view after this tab's Submit. */
export async function confirmSubmit(tabId: number): Promise<void> {
  // Through the tab chain, so a confirmation never overtakes the claim of the attempt it confirms.
  const tab = await tabSerial(() => readTab(tabId))
  if (!tab?.attemptId || !tab.applicationId) return
  const { uid, applicationId, attemptId } = tab
  await updateQueue((queue) => {
    const existing = queue.find((op) => op.attemptId === attemptId)
    if (existing) {
      existing.status = 'submitted'
      existing.confirmedBy = 'ats'
      existing.revision += 1
      return
    }
    // The record is already saved: queue the confirmation on its own (no cap: it carries no answers).
    queue.push({ uid, applicationId, attemptId, record: null, status: 'submitted', confirmedBy: 'ats', revision: 0 })
  })
  void flush()
}

// ---- Sync ----

class FlushTimeoutError extends Error {
  name = 'FlushTimeoutError'
}

class LookupTimeoutError extends Error {
  name = 'LookupTimeoutError'
}

/** Too many records are waiting; new ones are refused (and the popup says so) rather than dropping any. */
export class QueueFullError extends UserFacingError {
  name = 'QueueFullError'
  constructor() {
    super('Too many applications are waiting to sync.')
  }
}

/** An op that can never be written as it stands (kept and counted as failed, never dropped). */
class UnwritableOpError extends Error {
  name = 'UnwritableOpError'
}

function withTimeout<T>(work: Promise<T>, ms: number, timeoutError: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError()), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

/** Writes one op. Reads first, so retrying a write that already landed changes nothing. */
async function writeOp(op: QueuedOp): Promise<void> {
  const { db } = getServices()
  const parentRef = doc(db, applicationsPath(op.uid), op.applicationId)
  const attemptRef = doc(db, attemptsPath(op.uid, op.applicationId), op.attemptId)
  const [attempt, parent] = await Promise.all([getDoc(attemptRef), getDoc(parentRef)])
  const batch = writeBatch(db)
  if (!attempt.exists()) {
    // A confirmation whose record never reached Firestore (it failed earlier): nothing to confirm yet.
    if (!op.record) throw new UnwritableOpError()
    const clickedAt = Timestamp.fromMillis(op.record.clickedAt)
    batch.set(parentRef, { ...op.record.job, latest: { attemptId: op.attemptId, status: op.status, clickedAt } }, { merge: true })
    batch.set(attemptRef, {
      status: op.status,
      confirmedBy: op.confirmedBy,
      clickedAt,
      resume: op.record.resume,
      answers: op.record.answers,
    })
  } else {
    // A resolved attempt is final (the user or Ashby already answered); this op has nothing left to say.
    if ((attempt.data() as { status?: string }).status !== 'needs_confirmation') return
    batch.update(attemptRef, {
      status: op.status,
      confirmedBy: op.confirmedBy,
      ...(op.record ? { resume: op.record.resume, answers: op.record.answers } : {}),
    })
    const latest = (parent.data() as { latest?: { attemptId?: string } } | undefined)?.latest
    if (latest?.attemptId === op.attemptId) batch.update(parentRef, { 'latest.status': op.status })
  }
  await batch.commit()
}

const isRefused = (err: unknown) =>
  err instanceof UnwritableOpError || (err instanceof FirebaseError && REFUSED_FIREBASE_CODES.has(err.code))

let flushing: Promise<void> | null = null
let flushAgain = false

async function flushOnce(): Promise<void> {
  const user = await currentUser()
  if (!user) return
  const pending = (await serial(readQueue)).filter((op) => op.uid === user.uid && !op.failed)
  for (const op of pending) {
    let outcome: 'written' | 'failed'
    try {
      await withTimeout(writeOp(op), FLUSH_OP_TIMEOUT_MS, () => new FlushTimeoutError())
      outcome = 'written'
    } catch (err) {
      // Offline or signed out: stop here and keep the order; the next trigger resumes.
      if (!isRefused(err)) return
      outcome = 'failed'
    }
    await updateQueue((queue) => {
      const index = queue.findIndex((queued) => queued.attemptId === op.attemptId && queued.revision === op.revision)
      // Changed while it was being written (a re-click or confirmation): kept for the next pass.
      if (index === -1) return
      if (outcome === 'written') queue.splice(index, 1)
      else queue[index].failed = true
    })
  }
}

/** Syncs the signed-in user's queued records. Never rejects; concurrent calls share one pass plus one rerun. */
export function flush(): Promise<void> {
  if (flushing) {
    flushAgain = true
    return flushing
  }
  flushing = (async () => {
    try {
      do {
        flushAgain = false
        await flushOnce()
      } while (flushAgain)
    } catch {
      // Storage or auth unavailable: the queue is untouched and the next trigger retries.
    } finally {
      flushing = null
    }
  })()
  return flushing
}

/** After a sign-in, records Firestore refused earlier get another chance (the cause may have been the account). */
export async function retryFailed(): Promise<void> {
  await updateQueue((queue) => {
    for (const op of queue) delete op.failed
  })
  await flush()
}

// ---- Popup ----

/** Plain read (not queued behind a running flush), so the popup never waits on the network. */
export async function unsyncedCounts(uid: string): Promise<{ pending: number; failed: number; full: boolean }> {
  const queue = await readQueue()
  const mine = queue.filter((op) => op.uid === uid)
  const failed = mine.filter((op) => op.failed).length
  return { pending: mine.length - failed, failed, full: queue.length >= MAX_QUEUED_OPS }
}

/** The latest earlier application to this job, if any. Best effort: unknown is reported as none. */
export async function previousApplication(
  uid: string,
  page: { url: string; jobIdHint: string | null } | null,
): Promise<{ status: ApplicationStatus; clickedAt: number } | null> {
  if (!page) return null
  const key = await jobKeyFrom(page.url, sanitizeJobIdHint(page.jobIdHint))
  if (!key) return null
  const queued = (await readQueue())
    .filter((op) => op.uid === uid && op.applicationId === key.applicationId && op.record)
    .sort((a, b) => (b.record?.clickedAt ?? 0) - (a.record?.clickedAt ?? 0))[0]
  if (queued?.record) return { status: queued.status, clickedAt: queued.record.clickedAt }
  const lookup = getDoc(doc(getServices().db, applicationsPath(uid), key.applicationId)).then((snapshot) => {
    const latest = (snapshot.data() as { latest?: { status: ApplicationStatus; clickedAt: Timestamp } } | undefined)?.latest
    return latest ? { status: latest.status, clickedAt: latest.clickedAt.toMillis() } : null
  })
  return withTimeout(lookup, PREVIOUS_LOOKUP_TIMEOUT_MS, () => new LookupTimeoutError()).catch(() => null)
}
