import { isAllowedOrigin } from '../shared/allowlist'
import {
  attempt as attemptWith,
  type BackgroundRequest,
  type ContentRequest,
  type ContentResponses,
  type FillReport,
  type FillTarget,
  type KeywordInputs,
  isBackgroundRequest,
  type PopupState,
  type Result,
  sendToContent,
  type VariantOption,
} from '../shared/messages'
import { signIn, signOut } from './auth'
import { toUserMessage, UserFacingError } from './errors'
import { listVariants, loadFillData, loadResume, readProfile } from './fillData'
import { sanitizeJobIdHint } from '../shared/historySanitize'
import { forgetFrame, forgetTab, pickTarget, recordFrame, targetPage } from './frames'
import {
  confirmNavigation,
  confirmSubmit,
  flush,
  forgetHistoryTab,
  previousApplication,
  recordSubmit,
  rememberFill,
  retryFailed,
  unsyncedCounts,
} from './history'
import { currentUser, exposeE2eSignIn, requireUser } from './services'

const LAST_VARIANT_KEY = 'lastVariantId'
/** The page itself, as opposed to an iframe in it. */
const TOP_FRAME_ID = 0

exposeE2eSignIn()

const attempt = <T>(work: () => Promise<T>): Promise<Result<T>> => attemptWith(work, toUserMessage)

/** Last used, then the profile default, then the first usable variant; each only if it is still usable. */
function chooseVariant(variants: VariantOption[], lastUsed: unknown, profileDefault: string | null | undefined): string | null {
  const usable = (id: unknown) => variants.some((variant) => variant.id === id && variant.usable)
  if (typeof lastUsed === 'string' && usable(lastUsed)) return lastUsed
  if (profileDefault && usable(profileDefault)) return profileDefault
  return variants.find((variant) => variant.usable)?.id ?? null
}

async function getState(tabId: number): Promise<PopupState> {
  const user = await currentUser()
  if (!user) return { signedIn: false }
  // History is extra: it never fails or holds up the popup (both are local reads or capped lookups).
  void flush()
  const [profile, variants, stored, target, previous, unsynced] = await Promise.all([
    readProfile(user.uid),
    listVariants(user.uid),
    chrome.storage.local.get(LAST_VARIANT_KEY),
    pickTarget(tabId),
    targetPage(tabId).then((page) => previousApplication(user.uid, page)).catch(() => null),
    unsyncedCounts(user.uid).catch(() => ({ pending: 0, failed: 0, full: false })),
  ])
  return {
    signedIn: true,
    email: user.email ?? '',
    variants,
    selectedVariantId: chooseVariant(variants, stored[LAST_VARIANT_KEY], profile.defaultResumeId),
    target,
    previousApplication: previous,
    unsynced,
  }
}

async function requireTarget(tabId: number): Promise<FillTarget> {
  const target = await pickTarget(tabId)
  if (!target) throw new UserFacingError('No application form found on this page.')
  return target
}

/** Sends to the frame with the form; a frame that no longer answers is forgotten. */
async function sendToForm<R extends ContentRequest>(tabId: number, target: FillTarget, request: R): Promise<ContentResponses[R['type']]> {
  try {
    return await sendToContent(tabId, target.frameId, request)
  } catch {
    // The page navigated or was reloaded since it reported its form.
    await forgetFrame(tabId, target.frameId)
    throw new UserFacingError('The page changed. Reload the job page and try again.')
  }
}

async function fill(tabId: number, variantId: string | null): Promise<FillReport> {
  const user = await requireUser()
  const target = await requireTarget(tabId)
  // Read only now, on click; the payload is dropped when this handler returns.
  const payload = await loadFillData(user.uid, variantId)
  const result: Result<FillReport> = await sendToForm(tabId, target, { type: 'fill', payload })
  if (variantId !== null) await chrome.storage.local.set({ [LAST_VARIANT_KEY]: variantId })
  if (!result.ok) throw new UserFacingError(result.message)
  // Only a fill that ran makes a later Submit on this tab (for this job) one Complicate filled.
  await rememberFill(tabId, user.uid, await targetPage(tabId))
  return result.value
}

/** The job description, profile skills and resume for the popup's keyword check. Computed there, never stored. */
/**
 * The job description, from the form's frame when there is one. Otherwise from the page itself: job sites like
 * Ashby and Lever show the posting and the application form on separate tabs, and the posting tab has no form.
 */
async function readJobDescription(tabId: number): Promise<string> {
  const target = await pickTarget(tabId)
  if (target) return sendToForm(tabId, target, { type: 'jobDescription' })
  try {
    return await sendToContent(tabId, TOP_FRAME_ID, { type: 'jobDescription' })
  } catch {
    // No content script answers here: not a supported job site, or the page predates an extension reload.
    throw new UserFacingError('Open a job posting on Ashby, Greenhouse or Lever to check its keywords. If one is open, reload it.')
  }
}

async function keywordInputs(tabId: number, variantId: string | null): Promise<KeywordInputs> {
  const user = await requireUser()
  const [description, skills, resume] = await Promise.all([
    readJobDescription(tabId),
    // Skills only add keywords: without them the check still runs on the dictionary.
    readProfile(user.uid).then((profile) => profile.skills ?? [], () => []),
    loadResume(user.uid, variantId),
  ])
  return { description, skills, resume }
}

const isExtensionPage = (sender: chrome.runtime.MessageSender) =>
  sender.tab === undefined || sender.url?.startsWith(chrome.runtime.getURL('')) === true
/** The sending frame, if it is a content script on an allow-listed job site. */
function atsFrameOf(sender: chrome.runtime.MessageSender): { tabId: number; frameId: number; origin: string } | null {
  const tabId = sender.tab?.id
  const { frameId, origin } = sender
  if (tabId === undefined || frameId === undefined || origin === undefined || !isAllowedOrigin(origin)) return null
  return { tabId, frameId, origin }
}

async function handle(request: BackgroundRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  switch (request.type) {
    // From content scripts on allow-listed job sites only.
    case 'formDetected': {
      const frame = atsFrameOf(sender)
      if (frame) {
        const page = { url: sender.url, jobIdHint: sanitizeJobIdHint(request.jobIdHint) }
        await recordFrame(frame.tabId, frame.frameId, frame.origin, request.fieldCount, page)
      }
      return null
    }
    case 'formGone': {
      const frame = atsFrameOf(sender)
      if (frame) await forgetFrame(frame.tabId, frame.frameId)
      return null
    }
    case 'downloadResume':
      if (!atsFrameOf(sender)) return { ok: false, message: 'Not allowed.' }
      return attempt(async () => loadResume((await requireUser()).uid, request.variantId))
    case 'recordSubmit': {
      const frame = atsFrameOf(sender)
      if (!frame || !sender.url) return { ok: false, message: 'Not allowed.' }
      const pageUrl = sender.url
      return attempt(async () => {
        await recordSubmit(frame.tabId, pageUrl, request.submit)
        return null
      })
    }
    case 'submitConfirmed': {
      const frame = atsFrameOf(sender)
      if (frame) await confirmSubmit(frame.tabId).catch(() => {})
      return null
    }
    case 'confirmationPage': {
      const frame = atsFrameOf(sender)
      if (!frame || !sender.url) return { ok: false, message: 'Not allowed.' }
      const pageUrl = sender.url
      return attempt(async () => {
        await confirmNavigation(frame.tabId, pageUrl)
        return null
      })
    }
    // From the extension's own popup only: a job page can never start a fill or a sign-in.
    case 'getState':
      return isExtensionPage(sender) ? attempt(() => getState(request.tabId)) : null
    case 'signIn':
      if (!isExtensionPage(sender)) return null
      return attempt(async () => {
        await signIn()
        // Records refused for the previous session get another chance; never holds up the sign-in.
        void retryFailed().catch(() => {})
        return null
      })
    case 'signOut':
      return isExtensionPage(sender) ? attempt(async () => (await signOut(), null)) : null
    case 'fill':
      return isExtensionPage(sender) ? attempt(() => fill(request.tabId, request.variantId)) : null
    case 'keywordInputs':
      return isExtensionPage(sender) ? attempt(() => keywordInputs(request.tabId, request.variantId)) : null
    default: {
      const unhandled: never = request
      return unhandled
    }
  }
}

chrome.runtime.onMessage.addListener((request: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !isBackgroundRequest(request)) return false
  void handle(request, sender).then(sendResponse)
  return true // keeps sendResponse valid while the async handler runs
})

chrome.tabs.onRemoved.addListener((tabId) => {
  void forgetTab(tabId)
  void forgetHistoryTab(tabId)
})
// Records queued while the browser was closed or offline.
chrome.runtime.onStartup.addListener(() => void flush())
