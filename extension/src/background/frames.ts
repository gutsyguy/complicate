import type { FillTarget } from '../shared/messages'

// Frames that reported an application form, per tab. Kept in chrome.storage.session (memory only, cleared
// with the browser) so a restarted service worker still knows them. Holds no profile data.
// `url` (the frame's own page) is optional: entries stored before it existed have none.
type TabFrames = Record<string, { origin: string; fieldCount: number; url?: string; jobIdHint?: string | null }>

const keyFor = (tabId: number) => `frames:${tabId}`

async function read(tabId: number): Promise<TabFrames> {
  const stored = await chrome.storage.session.get(keyFor(tabId))
  return (stored[keyFor(tabId)] as TabFrames | undefined) ?? {}
}

export async function recordFrame(
  tabId: number,
  frameId: number,
  origin: string,
  fieldCount: number,
  page?: { url?: string; jobIdHint?: string | null },
) {
  const frames = await read(tabId)
  frames[frameId] = { origin, fieldCount, url: page?.url, jobIdHint: page?.jobIdHint ?? null }
  await chrome.storage.session.set({ [keyFor(tabId)]: frames })
}

export async function forgetFrame(tabId: number, frameId: number) {
  const frames = await read(tabId)
  delete frames[frameId]
  await chrome.storage.session.set({ [keyFor(tabId)]: frames })
}

export async function forgetTab(tabId: number) {
  await chrome.storage.session.remove(keyFor(tabId))
}

async function bestFrame(tabId: number): Promise<[string, TabFrames[string]] | null> {
  const entries = Object.entries(await read(tabId))
  if (entries.length === 0) return null
  return entries.reduce((a, b) => (b[1].fieldCount > a[1].fieldCount ? b : a))
}

/** The frame with the most form fields; embeds can put a form in a subframe. */
export async function pickTarget(tabId: number): Promise<FillTarget | null> {
  const best = await bestFrame(tabId)
  if (!best) return null
  const [frameId, frame] = best
  return { frameId: Number(frameId), origin: frame.origin, fieldCount: frame.fieldCount }
}

/** The page of the frame pickTarget chooses (its URL and the posting's id), when it was reported. */
export async function targetPage(tabId: number): Promise<{ url: string; jobIdHint: string | null } | null> {
  const frame = (await bestFrame(tabId))?.[1]
  return frame?.url ? { url: frame.url, jobIdHint: frame.jobIdHint ?? null } : null
}
