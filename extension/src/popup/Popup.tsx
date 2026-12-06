import { useEffect, useRef, useState } from 'react'
import { OPTIONS_URL, USE_EMULATORS } from '../background/config'
import {
  type FillReport,
  type PopupState,
  type ReportItem,
  sendToBackground,
  sendToContent,
} from '../shared/messages'
import { analyzeKeywords, type KeywordResult, KeywordResults } from './KeywordCheck'

const CONNECTION_LOST = 'The extension could not reach this page. Reload the job page and try again.'
type Action = 'signIn' | 'signOut' | 'fill' | 'retry' | 'keywords'

/** The tab to fill: the active one. E2E builds may name it in the URL, since the popup then runs in a tab itself. */
async function targetTabId(): Promise<number | null> {
  const fromUrl = Number(new URLSearchParams(location.search).get('tabId'))
  if (USE_EMULATORS && Number.isInteger(fromUrl) && fromUrl > 0) return fromUrl
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  return tab?.id ?? null
}

function ReportList({ title, items, className, onSelect }: { title: string; items: ReportItem[]; className?: string; onSelect: (key: string) => void }) {
  if (items.length === 0) return null
  return (
    <section className={className} aria-label={title}>
      <h2>{title} ({items.length})</h2>
      <ul>
        {items.map((entry) => (
          <li key={entry.key}>
            <button type="button" className="link" onClick={() => onSelect(entry.key)}>
              {entry.label}
              {entry.required && ' *'}
            </button>
            {entry.reason && <span className="reason">{entry.reason}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}

const applicationsText = (count: number) => `${count} application${count === 1 ? '' : 's'}`

/** Applications recorded but not yet saved to the account; never silent about ones that can't be saved. */
function UnsyncedNote({ pending, failed, full }: { pending: number; failed: number; full: boolean }) {
  const total = pending + failed
  if (total === 0 && !full) return null
  return (
    <p role="status" className={failed > 0 || full ? 'notice' : 'muted'}>
      {applicationsText(total)} not synced yet.
      {failed > 0 && ` ${applicationsText(failed)} couldn't be saved.`}
      {full && ' New applications are not being recorded until these sync.'}
      {failed > 0 && OPTIONS_URL && (
        <>
          {' '}
          <a href={`${OPTIONS_URL}#applications`} target="_blank" rel="noreferrer">
            See Applications
          </a>
        </>
      )}
    </p>
  )
}

export function Popup() {
  const [tabId, setTabId] = useState<number | null>(null)
  const [state, setState] = useState<PopupState | null>(null)
  const [variantId, setVariantId] = useState<string | null>(null)
  const [report, setReport] = useState<FillReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<Action | null>(null)
  const [keywords, setKeywords] = useState<KeywordResult | null>(null)
  // Bumped by every keyword check and resume change, so a slow check never shows results for another resume.
  const keywordCheck = useRef(0)

  /** Drops any keyword result, including one still being worked out, so it never sits next to another resume. */
  function clearKeywords() {
    keywordCheck.current++
    setKeywords(null)
  }

  async function refresh(tab: number) {
    const result = await sendToBackground({ type: 'getState', tabId: tab })
    if (!result.ok) return setError(result.message)
    setState(result.value)
    if (!result.value.signedIn) return
    setVariantId(result.value.selectedVariantId)
    const target = result.value.target
    if (target) setReport(await sendToContent(tab, target.frameId, { type: 'getReport' }).catch(() => null))
  }

  useEffect(() => {
    void targetTabId().then((tab) => {
      setTabId(tab)
      if (tab === null) setError('No active tab.')
      else void refresh(tab)
    })
  }, [])

  async function run(label: Action, work: () => Promise<void>) {
    setPending(label)
    setError(null)
    try {
      await work()
    } catch {
      setError(CONNECTION_LOST)
    } finally {
      setPending(null)
    }
  }

  const signIn = () => run('signIn', async () => {
    clearKeywords()
    const result = await sendToBackground({ type: 'signIn' })
    if (!result.ok) return setError(result.message)
    if (tabId !== null) await refresh(tabId)
  })
  const signOut = () => run('signOut', async () => {
    await sendToBackground({ type: 'signOut' })
    setReport(null)
    clearKeywords()
    if (tabId !== null) await refresh(tabId)
  })
  const fill = () => run('fill', async () => {
    if (tabId === null) return
    const result = await sendToBackground({ type: 'fill', tabId, variantId })
    if (!result.ok) return setError(result.message)
    setReport(result.value)
  })
  const retryResume = () => run('retry', async () => {
    if (tabId === null || !state?.signedIn || !state.target) return
    const result = await sendToContent(tabId, state.target.frameId, { type: 'retryResume' })
    if (!result.ok) return setError(result.message)
    setReport(result.value)
  })
  const checkKeywords = () => run('keywords', async () => {
    if (tabId === null) return
    const check = ++keywordCheck.current
    setKeywords(null)
    const result = await sendToBackground({ type: 'keywordInputs', tabId, variantId })
    if (check !== keywordCheck.current) return
    if (!result.ok) return setError(result.message)
    const outcome = await analyzeKeywords(result.value)
    if (check === keywordCheck.current) setKeywords(outcome)
  })
  const chooseVariant = (id: string | null) => {
    clearKeywords()
    setError(null)
    setVariantId(id)
  }
  const scrollTo = (key: string) => {
    if (tabId !== null && state?.signedIn && state.target) void sendToContent(tabId, state.target.frameId, { type: 'scrollTo', key }).catch(() => {})
  }

  return (
    <main>
      <div className="row">
        <h1>Complicate</h1>
        {OPTIONS_URL && (
          <a href={OPTIONS_URL} target="_blank" rel="noreferrer">
            Edit profile
          </a>
        )}
      </div>

      {state === null && !error && <p className="muted">Loading…</p>}

      {state && !state.signedIn && (
        <button type="button" className="primary" onClick={signIn} disabled={pending !== null}>
          {pending === 'signIn' ? 'Signing in…' : 'Sign in with Google'}
        </button>
      )}

      {state?.signedIn && (
        <>
          <div className="row">
            <p className="muted">Signed in as {state.email}</p>
            <button type="button" onClick={signOut} disabled={pending !== null}>
              Sign out
            </button>
          </div>

          <label>
            <h2>Resume to attach</h2>
            <select
              aria-label="Resume to attach"
              value={variantId ?? ''}
              disabled={pending === 'keywords'}
              onChange={(e) => chooseVariant(e.target.value || null)}
            >
              {state.variants.length === 0 && <option value="">No resumes yet: add one in your profile</option>}
              {state.variants.map((variant) => (
                <option key={variant.id} value={variant.id} disabled={!variant.usable}>
                  {variant.name}
                  {!variant.usable && ' (no file)'}
                </option>
              ))}
            </select>
          </label>

          {state.target ? (
            <>
              <p className="muted">Application form found on {new URL(state.target.origin).hostname}.</p>
              {state.previousApplication && (
                <p role="status" className="notice">
                  {state.previousApplication.status === 'submitted' ? 'You applied to this job on ' : 'You started an application to this job on '}
                  {new Date(state.previousApplication.clickedAt).toLocaleDateString()}.
                </p>
              )}
              <button type="button" className="primary" onClick={fill} disabled={pending !== null}>
                {pending === 'fill' ? 'Filling…' : 'Fill'}
              </button>
              <p className="muted">Review every answer, then press Submit yourself.</p>
            </>
          ) : (
            <p className="muted">Open an application form on Ashby, Greenhouse or Lever to fill it.</p>
          )}

          {/* Works on a posting's own tab too, which has no form (Ashby and Lever keep the two apart). */}
          <button type="button" onClick={checkKeywords} disabled={pending !== null}>
            {pending === 'keywords' ? 'Checking…' : 'Check keywords'}
          </button>
          {keywords && <KeywordResults result={keywords} />}

          {report && (
            <>
              <ReportList title="Needs your attention" items={report.needsAttention} className="attention" onSelect={scrollTo} />
              {report.resume === 'failed' && (
                <button type="button" onClick={retryResume} disabled={pending !== null}>
                  {pending === 'retry' ? 'Retrying…' : 'Retry attaching resume'}
                </button>
              )}
              <ReportList title="Filled" items={report.filled} onSelect={scrollTo} />
              <ReportList title="Left as is" items={report.skipped} onSelect={scrollTo} />
            </>
          )}
        </>
      )}

      {state?.signedIn && <UnsyncedNote {...state.unsynced} />}

      {error && (
        <p role="alert" className="alert">
          {error}
        </p>
      )}
    </main>
  )
}
