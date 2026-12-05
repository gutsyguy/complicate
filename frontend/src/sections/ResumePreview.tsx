import { useEffect, useEffectEvent, useState } from 'react'
import { fetchVerifiedResume, NotSignedInError } from '../api'
import { userMessage } from '../errors'
import type { AppServices } from '../firebase'
import { ErrorText } from '../ui'

type PreviewState = { status: 'loading' } | { status: 'ready'; url: string } | { status: 'failed'; message: string }

/**
 * Shows the exact resume an application sent, inline. Loaded only when mounted (the user opened it), checked
 * against the hash recorded at Submit, and freed when closed. Same approach as the Resumes tab's preview.
 */
export function ResumePreview({
  services,
  fileId,
  sha256,
  filename,
  onSessionExpired,
}: {
  services: AppServices
  fileId: string
  sha256: string
  filename: string
  onSessionExpired: () => void
}) {
  const [state, setState] = useState<PreviewState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  // Not a dependency: a new callback identity must not re-download the file.
  const onFailed = useEffectEvent((err: unknown) => {
    if (err instanceof NotSignedInError) onSessionExpired()
    setState({ status: 'failed', message: userMessage(err) })
  })

  useEffect(() => {
    let url: string | null = null
    let cancelled = false
    fetchVerifiedResume(services, fileId, sha256)
      .then((blob) => {
        if (cancelled) return
        url = URL.createObjectURL(blob)
        setState({ status: 'ready', url })
      })
      .catch((err: unknown) => {
        if (!cancelled) onFailed(err)
      })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [services, fileId, sha256, attempt])

  return (
    <div className="space-y-2">
      {state.status === 'loading' && <p className="text-sm text-slate-500">Loading preview…</p>}
      {state.status === 'failed' && (
        <div className="flex items-start gap-3">
          <ErrorText message={state.message} />
          <button
            type="button"
            className="btn"
            onClick={() => {
              setState({ status: 'loading' })
              setAttempt((count) => count + 1)
            }}
          >
            Retry
          </button>
        </div>
      )}
      {state.status === 'ready' && (
        <iframe
          title={`Preview of ${filename}`}
          src={state.url}
          className="h-[75vh] w-full rounded border border-slate-200 dark:border-slate-800"
        />
      )}
    </div>
  )
}
