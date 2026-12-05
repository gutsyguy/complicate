import { type ChangeEvent, useState } from 'react'
import { MAX_FILE_MB, NotSignedInError, type PreparedUpload, prepareUpload, uploadResume, UserFacingError } from './api'
import type { AppServices } from './firebase'

type UploadStatus =
  | { kind: 'idle' }
  | { kind: 'working'; label: string }
  | { kind: 'done'; id: string }
  | { kind: 'failed'; message: string; canRetry: boolean }

function failureMessage(err: unknown): string {
  if (err instanceof UserFacingError) return err.message
  console.error(err)
  return 'Something went wrong. Please try again.'
}

export function UploadPanel({ services, onSessionExpired }: { services: AppServices; onSessionExpired: () => void }) {
  // Kept until a new file is chosen, so Retry reuses the same id and never stores a duplicate.
  const [prepared, setPrepared] = useState<PreparedUpload | null>(null)
  const [status, setStatus] = useState<UploadStatus>({ kind: 'idle' })

  function upload(preparedUpload: PreparedUpload) {
    setStatus({ kind: 'working', label: 'Uploading…' })
    uploadResume(services, preparedUpload)
      .then(() => setStatus({ kind: 'done', id: preparedUpload.id }))
      .catch((err: unknown) => {
        const sessionExpired = err instanceof NotSignedInError
        if (sessionExpired) onSessionExpired()
        setStatus({ kind: 'failed', message: failureMessage(err), canRetry: !sessionExpired })
      })
  }

  function onFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = '' // choosing the same file again should still trigger a new upload
    if (!file) return
    setPrepared(null)
    setStatus({ kind: 'working', label: 'Checking file…' })
    prepareUpload(file)
      .then((next) => {
        setPrepared(next)
        upload(next)
      })
      .catch((err: unknown) => setStatus({ kind: 'failed', message: failureMessage(err), canRetry: false }))
  }

  const busy = status.kind === 'working'
  return (
    <section>
      <label>
        Upload a resume (PDF or DOCX, up to {MAX_FILE_MB} MB){' '}
        <input type="file" accept=".pdf,.docx" onChange={onFileChosen} disabled={busy} />
      </label>
      <p role="status">
        {status.kind === 'working' && status.label}
        {status.kind === 'done' && <>Uploaded as <code>{status.id}</code></>}
      </p>
      {status.kind === 'failed' && (
        <p role="alert">
          {status.message}{' '}
          {status.canRetry && prepared && (
            <button type="button" onClick={() => upload(prepared)}>
              Retry
            </button>
          )}
        </p>
      )}
    </section>
  )
}
