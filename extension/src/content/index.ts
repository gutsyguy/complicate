import {
  attempt,
  type ContentRequest,
  type ContentResponses,
  isContentRequest,
  type ResumeResult,
  sendToBackground,
} from '../shared/messages'
import type { Adapter } from './adapter'
import type { AtsId } from '../../../frontend/src/profileModel'
import { atsOfHost } from '../shared/allowlist'
import { ashby } from './ashby'
import { greenhouse } from './greenhouse'
import { lever } from './lever'
import { FillBusyError, getReport, retryResume, runFill, scrollToField, trackUserEdits } from './fill'
import { watchSubmits } from './history'

const ANNOUNCE_DEBOUNCE_MS = 500
const BUSY_MESSAGE = 'A fill is already running on this page.'
const FAILED_MESSAGE = 'Could not fill this form. Nothing was changed; fill it in yourself.'

// Never forwards the raw error: it could quote page or profile text.
const toMessage = (err: unknown) => (err instanceof FillBusyError ? BUSY_MESSAGE : FAILED_MESSAGE)

async function downloadResume(variantId: string | null): Promise<ResumeResult> {
  const result = await sendToBackground({ type: 'downloadResume', variantId })
  return result.ok ? result.value : { ok: false, variantId, reason: result.message }
}

/** One adapter per job site; which hosts belong to which site is src/shared/allowlist.ts's to say. */
const ADAPTERS: Readonly<Record<AtsId, Adapter>> = { ashby, greenhouse, lever }

async function handle(adapter: Adapter, request: ContentRequest): Promise<ContentResponses[ContentRequest['type']]> {
  switch (request.type) {
    case 'fill':
      return attempt(() => runFill(adapter, request.payload), toMessage)
    case 'getReport':
      return getReport()
    case 'scrollTo':
      scrollToField(adapter, request.key)
      return null
    case 'retryResume':
      return attempt(() => retryResume(adapter, downloadResume), toMessage)
    case 'jobDescription':
      return adapter.jobInfo().description
    default: {
      const unhandled: never = request
      return unhandled
    }
  }
}

/** Tells the service worker whether this frame has an application form (sites may render it after loading). */
function announceForm(adapter: Adapter) {
  let lastCount = -1
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    const count = adapter.detect() ? adapter.extract().length : 0
    if (count === lastCount) return
    lastCount = count
    // Fails only when the extension was reloaded under this page; the popup then asks for a page reload.
    const message =
      count > 0 ? ({ type: 'formDetected', fieldCount: count, jobIdHint: adapter.jobIdHint() } as const) : ({ type: 'formGone' } as const)
    sendToBackground(message).catch(() => {})
  }
  // Leaving the page (or SPA teardown) withdraws the form, so the popup never offers Fill for a page that is gone.
  addEventListener('pagehide', () => {
    if (lastCount > 0) sendToBackground({ type: 'formGone' }).catch(() => {})
    lastCount = -1
  })
  new MutationObserver(() => {
    clearTimeout(timer)
    timer = setTimeout(check, ANNOUNCE_DEBOUNCE_MS)
  }).observe(document.documentElement, { childList: true, subtree: true })
  check()
}

const ats = atsOfHost(location.hostname)
const adapter = ats ? ADAPTERS[ats] : null
if (adapter) {
  chrome.runtime.onMessage.addListener((request: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || !isContentRequest(request)) return false
    void handle(adapter, request).then(sendResponse)
    return true
  })
  trackUserEdits(adapter)
  watchSubmits(adapter)
  announceForm(adapter)
}
