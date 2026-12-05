import type {
  EligibilityInput,
  PersonalInfo,
  Preferences,
  SelfId,
} from '../../../frontend/src/profileModel'

/** Everything a fill needs. It lives only in memory: never stored, logged or put into the page. */
export interface FillPayload {
  personal: Partial<PersonalInfo>
  preferences: Partial<Preferences>
  /** A missing answer means "decline" (docs/ROADMAP.md, M1). */
  selfId: SelfId
  /** Keyed by ISO 3166-1 alpha-2 country code. */
  eligibility: Record<string, EligibilityInput>
  currentJob: { company: string; title: string } | null
  latestSchool: string | null
  resume: ResumeResult
}

export type ResumeResult =
  | { ok: true; variantId: string; filename: string; contentType: string; base64: string }
  | { ok: false; variantId: string | null; reason: string }

/** One line of the fill report. Labels only: answers are never included. */
export interface ReportItem {
  key: string
  label: string
  required: boolean
  reason?: string
}

export interface FillReport {
  filled: ReportItem[]
  needsAttention: ReportItem[]
  /** Optional questions the extension has no answer for; left as they are, not highlighted. */
  skipped: ReportItem[]
  resume: 'attached' | 'failed' | 'not_asked' | 'already_present'
}

export interface VariantOption {
  id: string
  name: string
  /** False when the variant has no non-archived version to send. */
  usable: boolean
}

export interface FillTarget {
  frameId: number
  origin: string
  fieldCount: number
}

export type PopupState =
  | { signedIn: false }
  | {
      signedIn: true
      email: string
      variants: VariantOption[]
      selectedVariantId: string | null
      target: FillTarget | null
    }

/** Error results carry a fixed user-facing message (see background/errors.ts); raw errors never cross. */
export type Result<T> = { ok: true; value: T } | { ok: false; message: string }

/** Runs `work`, turning any failure into a fixed message via `toMessage` (never the raw error). */
export async function attempt<T>(work: () => Promise<T>, toMessage: (err: unknown) => string): Promise<Result<T>> {
  try {
    return { ok: true, value: await work() }
  } catch (err) {
    return { ok: false, message: toMessage(err) }
  }
}

// ---- Requests, by receiver ----

/** Sent to the service worker (from the popup or a content script). */
export type BackgroundRequest =
  | { type: 'getState'; tabId: number }
  | { type: 'signIn' }
  | { type: 'signOut' }
  | { type: 'fill'; tabId: number; variantId: string | null }
  | { type: 'formDetected'; fieldCount: number }
  | { type: 'formGone' }
  | { type: 'downloadResume'; variantId: string | null }

/** Sent to a content script (from the popup or the service worker). */
export type ContentRequest =
  | { type: 'fill'; payload: FillPayload }
  | { type: 'getReport' }
  | { type: 'scrollTo'; key: string }
  | { type: 'retryResume' }

const BACKGROUND_REQUEST_TYPES: ReadonlySet<string> = new Set<BackgroundRequest['type']>([
  'getState', 'signIn', 'signOut', 'fill', 'formDetected', 'formGone', 'downloadResume',
])
const CONTENT_REQUEST_TYPES: ReadonlySet<string> = new Set<ContentRequest['type']>(['fill', 'getReport', 'scrollTo', 'retryResume'])

const typeOf = (value: unknown) => (typeof value === 'object' && value !== null && 'type' in value ? value.type : undefined)

/** Messages arrive untyped at runtime; only known request types are handled. */
export function isBackgroundRequest(value: unknown): value is BackgroundRequest {
  const type = typeOf(value)
  return typeof type === 'string' && BACKGROUND_REQUEST_TYPES.has(type)
}

export function isContentRequest(value: unknown): value is ContentRequest {
  const type = typeOf(value)
  return typeof type === 'string' && CONTENT_REQUEST_TYPES.has(type)
}

export interface BackgroundResponses {
  getState: Result<PopupState>
  signIn: Result<null>
  signOut: Result<null>
  fill: Result<FillReport>
  formDetected: null
  formGone: null
  downloadResume: Result<ResumeResult>
}

export interface ContentResponses {
  fill: Result<FillReport>
  getReport: FillReport | null
  scrollTo: null
  retryResume: Result<FillReport>
}

export function sendToBackground<R extends BackgroundRequest>(request: R): Promise<BackgroundResponses[R['type']]> {
  return chrome.runtime.sendMessage(request)
}

export function sendToContent<R extends ContentRequest>(
  tabId: number,
  frameId: number,
  request: R,
): Promise<ContentResponses[R['type']]> {
  return chrome.tabs.sendMessage(tabId, request, { frameId })
}
