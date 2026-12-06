// Records the user's Submit on a form Complicate filled (docs/ROADMAP.md, M5). It only reads the page: it never
// prevents, delays or causes a submit. The service worker owns ids, durability and the job key.
import {
  MAX_ANSWER_LABEL_LENGTH,
  MAX_ANSWER_VALUE_LENGTH,
  MAX_ANSWERS,
  type RecordedAnswer,
  type RecordedResume,
} from '../../../frontend/src/profileModel'
import { sendToBackground, type SubmitSnapshot } from '../shared/messages'
import { normalizeText } from '../shared/normalize'
import type { Adapter, AdapterField } from './adapter'
import { DECLINE_OPTIONS } from './dictionary'
import { hasFilledHere, isBusy, resumeAtSubmit, resumeHint } from './fill'
import { answerCategory } from './matcher'

const CONFIRM_DEBOUNCE_MS = 300
/** An in-page success view (Ashby's) normally appears within seconds; stop watching after this. */
const CONFIRM_WATCH_MAX_MS = 5 * 60_000
const SEND_RETRY_DELAY_MS = 2_000
/** A confirmation page right after loading may still be settling; one retry covers a service worker that is waking up. */
const CONFIRMATION_PAGE_RETRY_DELAY_MS = 1_000

const DECLINE_SET: ReadonlySet<string> = new Set(DECLINE_OPTIONS.map(normalizeText))

/** One answer as it may be kept: values only for recognized, non-sensitive questions. */
function recordAnswer(adapter: Adapter, field: AdapterField): RecordedAnswer {
  const label = field.label.slice(0, MAX_ANSWER_LABEL_LENGTH)
  const value = adapter.readValue(field)
  if (value === '') return { label, state: 'unanswered', value: null }
  switch (answerCategory(field)) {
    case 'known':
      return { label, state: 'answered', value: value.slice(0, MAX_ANSWER_VALUE_LENGTH) }
    case 'sensitive':
      return { label, state: DECLINE_SET.has(normalizeText(value)) ? 'declined' : 'answered', value: null }
    case 'unknown':
      return { label, state: 'answered', value: null }
  }
}

/** Sends one snapshot, retrying once: the service worker may be waking up. Failures are left to the next click. */
async function send(submit: SubmitSnapshot): Promise<void> {
  for (const delay of [0, SEND_RETRY_DELAY_MS]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    try {
      const result = await sendToBackground({ type: 'recordSubmit', submit })
      if (result.ok) return
    } catch {
      // The extension was reloaded under this page; retried below, then given up.
    }
  }
}

let stopConfirmWatch: (() => void) | null = null

/** Reports the site's in-page success view once, but only if it appears after this click (an earlier one doesn't count). */
function watchConfirmation(adapter: Adapter, recorded: Promise<void>) {
  const submissionConfirmed = adapter.submissionConfirmed
  // Sites that confirm by navigating to another page report it from that page (watchConfirmationPage).
  if (!submissionConfirmed) return
  stopConfirmWatch?.()
  let debounce: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    observer.disconnect()
    clearTimeout(debounce)
    clearTimeout(deadline)
    stopConfirmWatch = null
  }
  const check = () => {
    if (!submissionConfirmed()) return
    stop()
    // After the record, so the service worker knows the attempt it confirms.
    void recorded.then(() => sendToBackground({ type: 'submitConfirmed' })).catch(() => {})
  }
  const observer = new MutationObserver(() => {
    clearTimeout(debounce)
    debounce = setTimeout(check, CONFIRM_DEBOUNCE_MS)
  })
  const deadline = setTimeout(stop, CONFIRM_WATCH_MAX_MS)
  observer.observe(document.body, { childList: true, subtree: true })
  stopConfirmWatch = stop
}

/** Set while one user action is handled: a click on a form's submit button also fires `submit` in the same task. */
let handlingSubmit = false

function onSubmit(adapter: Adapter, event: Event) {
  const isSubmitClick = event.type === 'click' && event.target instanceof Element && event.target.closest(adapter.submitSelector)
  if (!isSubmitClick && event.type !== 'submit') return
  if (handlingSubmit) return
  // Only the user's own Submit, on a form Complicate filled, and never while a fill is writing (it is blocked then).
  if (!event.isTrusted || isBusy() || !hasFilledHere() || !adapter.formPresent()) return
  handlingSubmit = true
  setTimeout(() => {
    handlingSubmit = false
  })
  // Read now: the page may replace the form as soon as this handler returns.
  const fields = adapter.extract()
  const answers = fields.slice(0, MAX_ANSWERS).map((field) => recordAnswer(adapter, field))
  const job = adapter.jobInfo()
  const clickedAt = Date.now()
  const snapshot = (resume: RecordedResume): SubmitSnapshot => ({ ...job, clickedAt, answers, resume })
  // Sent twice: at once with a cautious resume, then with the hash-checked one. Both land on the same attempt.
  const recorded = send(snapshot(resumeHint(adapter, fields))).then(async () => send(snapshot(await resumeAtSubmit(adapter, fields))))
  watchConfirmation(adapter, recorded)
}

/**
 * On a site's confirmation page (reached by navigating after a Submit), tells the service worker once. It decides
 * whether this tab's recent Submit is the one confirmed; a bookmarked or stray confirmation page confirms nothing.
 */
function reportConfirmationPage(adapter: Adapter) {
  if (!adapter.confirmationPath?.test(location.pathname) || location.pathname === reportedConfirmationPath) return
  reportedConfirmationPath = location.pathname
  void (async () => {
    for (const delay of [0, CONFIRMATION_PAGE_RETRY_DELAY_MS]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      try {
        const result = await sendToBackground({ type: 'confirmationPage' })
        if (result.ok) return
      } catch {
        // The service worker is waking up or the extension was reloaded; retried once, then given up.
      }
    }
  })()
}

/** The confirmation page already reported, so a page that re-renders reports it once. */
let reportedConfirmationPath: string | null = null

export function watchSubmits(adapter: Adapter) {
  const onEvent = (event: Event) => onSubmit(adapter, event)
  document.addEventListener('click', onEvent, true)
  document.addEventListener('submit', onEvent, true)
  reportConfirmationPage(adapter)
  if (!adapter.confirmationPath) return
  // A single-page app can reach its confirmation page without a page load: its content changes with the URL.
  let debounce: ReturnType<typeof setTimeout> | undefined
  const recheck = () => {
    clearTimeout(debounce)
    debounce = setTimeout(() => reportConfirmationPage(adapter), CONFIRM_DEBOUNCE_MS)
  }
  addEventListener('popstate', recheck)
  new MutationObserver(recheck).observe(document.documentElement, { childList: true, subtree: true })
}
