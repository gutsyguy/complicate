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
import * as ashby from './ashby'
import { DECLINE_OPTIONS } from './dictionary'
import { hasFilledHere, isBusy, resumeAtSubmit, resumeHint } from './fill'
import { answerCategory } from './matcher'

const CONFIRM_DEBOUNCE_MS = 300
/** Ashby's success view normally appears within seconds; stop watching after this. */
const CONFIRM_WATCH_MAX_MS = 5 * 60_000
const SEND_RETRY_DELAY_MS = 2_000

const DECLINE_SET: ReadonlySet<string> = new Set(DECLINE_OPTIONS.map(normalizeText))

/** One answer as it may be kept: values only for recognized, non-sensitive questions. */
function recordAnswer(field: ashby.AshbyField): RecordedAnswer {
  const label = field.label.slice(0, MAX_ANSWER_LABEL_LENGTH)
  const value = ashby.readValue(field)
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

/** Reports Ashby's success view once, but only if it appears after this click (an earlier one doesn't count). */
function watchConfirmation(recorded: Promise<void>) {
  stopConfirmWatch?.()
  let debounce: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    observer.disconnect()
    clearTimeout(debounce)
    clearTimeout(deadline)
    stopConfirmWatch = null
  }
  const check = () => {
    if (!ashby.submissionConfirmed()) return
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

function onSubmit(event: Event) {
  const isSubmitClick = event.type === 'click' && event.target instanceof Element && event.target.closest(ashby.SUBMIT_BUTTON)
  if (!isSubmitClick && event.type !== 'submit') return
  if (handlingSubmit) return
  // Only the user's own Submit, on a form Complicate filled, and never while a fill is writing (it is blocked then).
  if (!event.isTrusted || isBusy() || !hasFilledHere() || !ashby.formPresent()) return
  handlingSubmit = true
  setTimeout(() => {
    handlingSubmit = false
  })
  // Read now: the page may replace the form as soon as this handler returns.
  const fields = ashby.extract()
  const answers = fields.slice(0, MAX_ANSWERS).map(recordAnswer)
  const job = ashby.jobInfo()
  const clickedAt = Date.now()
  const snapshot = (resume: RecordedResume): SubmitSnapshot => ({ ...job, clickedAt, answers, resume })
  // Sent twice: at once with a cautious resume, then with the hash-checked one. Both land on the same attempt.
  const recorded = send(snapshot(resumeHint(fields))).then(async () => send(snapshot(await resumeAtSubmit(fields))))
  watchConfirmation(recorded)
}

export function watchSubmits() {
  document.addEventListener('click', onSubmit, true)
  document.addEventListener('submit', onSubmit, true)
}
