import type { FillTarget } from '../shared/messages'

// Frames that reported an application form, per tab. Kept in chrome.storage.session (memory only, cleared
// with the browser) so a restarted service worker still knows them. Holds no profile data.
type TabFrames = Record<string, { origin: string; fieldCount: number }>

const keyFor = (tabId: number) => `frames:${tabId}`

async function read(tabId: number): Promise<TabFrames> {
  const stored = await chrome.storage.session.get(keyFor(tabId))
  return (stored[keyFor(tabId)] as TabFrames | undefined) ?? {}
}

export async function recordFrame(tabId: number, frameId: number, origin: string, fieldCount: number) {
  const frames = await read(tabId)
  frames[frameId] = { origin, fieldCount }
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

/** The frame with the most form fields; embeds can put a form in a subframe. */
export async function pickTarget(tabId: number): Promise<FillTarget | null> {
  const entries = Object.entries(await read(tabId))
  if (entries.length === 0) return null
  const [frameId, best] = entries.reduce((a, b) => (b[1].fieldCount > a[1].fieldCount ? b : a))
  return { frameId: Number(frameId), origin: best.origin, fieldCount: best.fieldCount }
}
