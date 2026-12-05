import type { User } from 'firebase/auth'
import { type ChangeEvent, type FormEvent, useEffect, useEffectEvent, useState } from 'react'
import {
  downloadResume,
  InvalidFileError,
  MAX_FILE_MB,
  NotSignedInError,
  type PreparedUpload,
  prepareUpload,
  uploadResume,
} from '../api'
import { userMessage } from '../errors'
import type { AppServices } from '../firebase'
import {
  addVersion,
  createVariant,
  MAX_VARIANT_NAME_LENGTH,
  newDocumentId,
  type Profile,
  profilePath,
  renameVariant,
  resumesPath,
  type ResumeVariant,
  type ResumeVersion,
  setDefaultResume,
  setVariantArchived,
  setVersionArchived,
  versionsPath,
} from '../profile'
import { useCollection, useDocument } from '../useFirestore'
import { ErrorText, Loaded, SectionHeader } from '../ui'
import { useAction } from '../useAction'

interface Session {
  services: AppServices
  user: User
  onSessionExpired: () => void
}

const BYTES_PER_KB = 1024
// Revoking a blob URL right after click() can cancel the download in some browsers.
const BLOB_REVOKE_DELAY_MS = 1000

function formatSize(bytes: number): string {
  return bytes < BYTES_PER_KB * BYTES_PER_KB
    ? `${Math.ceil(bytes / BYTES_PER_KB)} KB`
    : `${(bytes / BYTES_PER_KB / BYTES_PER_KB).toFixed(1)} MB`
}

function formatUploadedAt(version: ResumeVersion): string {
  return version.uploadedAt ? version.uploadedAt.toDate().toLocaleString() : 'Just now'
}

const newestFirst = (a: ResumeVersion, b: ResumeVersion) =>
  (b.uploadedAt?.toMillis() ?? Number.MAX_SAFE_INTEGER) - (a.uploadedAt?.toMillis() ?? Number.MAX_SAFE_INTEGER)

/** Saves a blob under the original filename via a temporary link. */
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), BLOB_REVOKE_DELAY_MS)
}

// ---- Preview ----

type PreviewState = { status: 'loading' } | { status: 'ready'; url: string } | { status: 'failed'; message: string }

/** Downloads the PDF with the user's token and shows it from a blob: URL, which is revoked when it changes. */
function PreviewPanel({ session, version, onClose }: { session: Session; version: ResumeVersion; onClose: () => void }) {
  const [state, setState] = useState<PreviewState>({ status: 'loading' })
  const { services } = session
  // Not a dependency: a new callback identity must not re-download the file.
  const onDownloadFailed = useEffectEvent((err: unknown) => {
    if (err instanceof NotSignedInError) session.onSessionExpired()
    setState({ status: 'failed', message: userMessage(err) })
  })

  useEffect(() => {
    let url: string | null = null
    let cancelled = false
    downloadResume(services, version.fileId)
      .then((blob) => {
        if (cancelled) return
        url = URL.createObjectURL(blob)
        setState({ status: 'ready', url })
      })
      .catch((err: unknown) => {
        if (!cancelled) onDownloadFailed(err)
      })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [services, version.fileId])

  return (
    <div className="card space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="truncate font-semibold">Preview: {version.filename}</h3>
        <button type="button" className="btn" onClick={onClose}>
          Close preview
        </button>
      </div>
      {state.status === 'loading' && <p className="text-sm text-slate-500">Loading preview…</p>}
      {state.status === 'failed' && <ErrorText message={state.message} />}
      {state.status === 'ready' && (
        <iframe title={`Preview of ${version.filename}`} src={state.url} className="h-[75vh] w-full rounded border border-slate-200 dark:border-slate-800" />
      )}
    </div>
  )
}

// ---- Upload ----

type UploadStatus =
  | { kind: 'idle' }
  | { kind: 'working'; label: string }
  | { kind: 'done'; filename: string }
  /** `stage` says which step to retry: the file upload (then the save), or only the Firestore save. */
  | { kind: 'failed'; message: string; stage: 'upload' | 'save' | null }

function VersionUploader({ session, variant, versions }: { session: Session; variant: ResumeVariant; versions: ResumeVersion[] }) {
  const { services, user, onSessionExpired } = session
  // Kept until a new file is chosen, so a retry reuses the same id and never stores a duplicate.
  const [retryableUpload, setRetryableUpload] = useState<{ upload: PreparedUpload; filename: string } | null>(null)
  const [status, setStatus] = useState<UploadStatus>({ kind: 'idle' })

  async function uploadAndRecord(upload: PreparedUpload, filename: string, fromStage: 'upload' | 'save') {
    let stage = fromStage
    try {
      if (stage === 'upload') {
        setStatus({ kind: 'working', label: 'Uploading…' })
        await uploadResume(services, upload)
        stage = 'save'
      }
      setStatus({ kind: 'working', label: 'Saving…' })
      await addVersion(services, user.uid, variant.id, upload, filename)
      setRetryableUpload(null)
      setStatus({ kind: 'done', filename })
    } catch (err) {
      const sessionExpired = err instanceof NotSignedInError
      if (sessionExpired) onSessionExpired()
      setStatus({ kind: 'failed', message: userMessage(err), stage: sessionExpired ? null : stage })
    }
  }

  async function onFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = '' // choosing the same file again should still trigger a new attempt
    if (!file) return
    setRetryableUpload(null)
    setStatus({ kind: 'working', label: 'Checking file…' })
    try {
      const upload = await prepareUpload(file)
      if (upload.type !== 'pdf') throw new InvalidFileError('Only PDF files can be uploaded, so they can be previewed.')
      const duplicate = versions.find((version) => version.sha256 === upload.sha256)
      if (duplicate) throw new InvalidFileError(`This file is already uploaded to ${variant.name} as ${duplicate.filename}.`)
      setRetryableUpload({ upload, filename: file.name })
      await uploadAndRecord(upload, file.name, 'upload')
    } catch (err) {
      setStatus({ kind: 'failed', message: userMessage(err), stage: null })
    }
  }

  const busy = status.kind === 'working'
  const retryStage = status.kind === 'failed' ? status.stage : null
  const inputId = `upload-${variant.id}`
  return (
    <div className="space-y-1">
      <label htmlFor={inputId} className={`btn ${busy ? 'pointer-events-none opacity-50' : 'cursor-pointer'}`}>
        Upload new version
      </label>
      <input id={inputId} type="file" accept=".pdf,application/pdf" className="sr-only" onChange={onFileChosen} disabled={busy} />
      <p className="text-xs text-slate-500">PDF, up to {MAX_FILE_MB} MB.</p>
      <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
        {status.kind === 'working' && status.label}
        {status.kind === 'done' && `Uploaded ${status.filename}.`}
      </p>
      {status.kind === 'failed' && (
        <div role="alert" className="alert flex flex-wrap items-center gap-2">
          <span>{status.message}</span>
          {retryStage && retryableUpload && (
            <button
              type="button"
              className="btn"
              onClick={() => void uploadAndRecord(retryableUpload.upload, retryableUpload.filename, retryStage)}
            >
              {retryStage === 'save' ? 'Retry save' : 'Retry'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ---- Variants ----

function VersionRow({
  session,
  variant,
  version,
  isCurrent,
  onPreview,
}: {
  session: Session
  variant: ResumeVariant
  version: ResumeVersion
  isCurrent: boolean
  onPreview: () => void
}) {
  const action = useAction(session.onSessionExpired)
  const { services, user } = session
  return (
    <li className={`flex flex-wrap items-center justify-between gap-2 py-2 ${version.archived ? 'opacity-60' : ''}`}>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">
          {version.filename}
          {isCurrent && <span className="chip ml-2 py-0 text-xs">Current</span>}
          {version.archived && <span className="ml-2 text-xs text-slate-500">Archived</span>}
        </p>
        <p className="text-xs text-slate-500">
          {formatUploadedAt(version)} · {formatSize(version.size)}
        </p>
        <ErrorText message={action.error} />
      </div>
      <div className="flex gap-2">
        <button type="button" className="btn" onClick={onPreview}>
          Preview
        </button>
        <button
          type="button"
          className="btn"
          disabled={action.pending}
          onClick={() => void action.run(async () => saveBlob(await downloadResume(services, version.fileId), version.filename))}
        >
          Download
        </button>
        <button
          type="button"
          className="btn"
          disabled={action.pending}
          onClick={() =>
            void action.run(() => setVersionArchived(services, user.uid, variant.id, version.id, !version.archived))
          }
        >
          {version.archived ? 'Restore' : 'Archive'}
        </button>
      </div>
    </li>
  )
}

function VariantNameForm({
  initialName,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initialName: string
  submitLabel: string
  onSubmit: (name: string) => Promise<void>
  onCancel?: () => void
}) {
  const [name, setName] = useState(initialName)
  const action = useAction()
  const inputId = `variant-name-${submitLabel}-${initialName}`

  async function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = name.trim()
    if (trimmed === '') return
    if (await action.run(() => onSubmit(trimmed))) setName(initialName)
  }

  return (
    <form onSubmit={submit} className="space-y-1">
      <div className="flex gap-2">
        <label htmlFor={inputId} className="sr-only">
          Variant name
        </label>
        <input
          id={inputId}
          className="input"
          placeholder="e.g. Fullstack, Infra"
          maxLength={MAX_VARIANT_NAME_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={action.pending || name.trim() === ''}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      <ErrorText message={action.error} />
    </form>
  )
}

function VariantCard({
  session,
  variant,
  isDefault,
  onPreview,
}: {
  session: Session
  variant: ResumeVariant
  isDefault: boolean
  onPreview: (version: ResumeVersion) => void
}) {
  const { services, user } = session
  const versions = useCollection<ResumeVersion>(services, versionsPath(user.uid, variant.id))
  const [renaming, setRenaming] = useState(false)
  const action = useAction()

  return (
    <li className={`card space-y-3 ${variant.archived ? 'opacity-70' : ''}`} aria-label={`Resume variant ${variant.name}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {renaming ? (
          <VariantNameForm
            initialName={variant.name}
            submitLabel="Rename"
            onSubmit={async (name) => {
              await renameVariant(services, user.uid, variant.id, name)
              setRenaming(false)
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <h3 className="text-lg font-semibold">
            {variant.name}
            {isDefault && <span className="chip ml-2 py-0 text-xs">Default</span>}
            {variant.archived && <span className="ml-2 text-sm font-normal text-slate-500">Archived</span>}
          </h3>
        )}
        <div className="flex flex-wrap gap-2">
          {!renaming && (
            <button type="button" className="btn" onClick={() => setRenaming(true)}>
              Rename
            </button>
          )}
          {!variant.archived && !isDefault && (
            <button
              type="button"
              className="btn"
              disabled={action.pending}
              onClick={() => void action.run(() => setDefaultResume(services, user.uid, variant.id))}
            >
              Make default
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={action.pending}
            onClick={() => void action.run(() => setVariantArchived(services, user.uid, variant.id, !variant.archived))}
          >
            {variant.archived ? 'Restore' : 'Archive'}
          </button>
        </div>
      </div>
      <ErrorText message={action.error} />
      <Loaded state={versions}>
        {(items) => {
          const sorted = [...items].sort(newestFirst)
          const current = sorted.find((version) => !version.archived)
          return (
            <>
              {!variant.archived && <VersionUploader session={session} variant={variant} versions={items} />}
              {sorted.length === 0 ? (
                <p className="text-sm text-slate-500">No versions yet.</p>
              ) : (
                <>
                  {!current && <p className="text-sm text-slate-500">No current version: every version is archived.</p>}
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800" aria-label={`${variant.name} versions`}>
                    {sorted.map((version) => (
                      <VersionRow
                        key={version.id}
                        session={session}
                        variant={variant}
                        version={version}
                        isCurrent={version.id === current?.id}
                        onPreview={() => onPreview(version)}
                      />
                    ))}
                  </ul>
                </>
              )}
            </>
          )
        }}
      </Loaded>
    </li>
  )
}

export function ResumesSection({ services, user, onSessionExpired }: Session) {
  const session: Session = { services, user, onSessionExpired }
  const variants = useCollection<ResumeVariant>(services, resumesPath(user.uid))
  const profile = useDocument<Profile>(services, profilePath(user.uid))
  const [showArchived, setShowArchived] = useState(false)
  const [preview, setPreview] = useState<ResumeVersion | null>(null)
  const defaultResumeId = profile.status === 'ready' ? (profile.data?.defaultResumeId ?? null) : null

  return (
    <section className="space-y-4">
      <SectionHeader
        title="Resumes"
        description="One variant per kind of role (e.g. Fullstack, Infra). Each upload adds a version; nothing is deleted."
      />
      <div className="card">
        <h3 className="mb-2 text-sm font-semibold">New variant</h3>
        <VariantNameForm
          initialName=""
          submitLabel="Create"
          onSubmit={(name) => {
            const id = newDocumentId(services, resumesPath(user.uid))
            return createVariant(services, user.uid, id, name)
          }}
        />
      </div>
      {preview && <PreviewPanel key={preview.fileId} session={session} version={preview} onClose={() => setPreview(null)} />}
      <Loaded state={variants}>
        {(items) => {
          const archivedCount = items.filter((variant) => variant.archived).length
          const visible = items
            .filter((variant) => showArchived || !variant.archived)
            .sort((a, b) => a.name.localeCompare(b.name))
          // A default that is missing or archived counts as no default.
          const activeDefault = items.some((variant) => variant.id === defaultResumeId && !variant.archived)
            ? defaultResumeId
            : null
          return (
            <>
              {archivedCount > 0 && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
                  Show archived ({archivedCount})
                </label>
              )}
              {visible.length === 0 ? (
                <p className="text-sm text-slate-500">No resume variants yet. Create one above, then upload a PDF.</p>
              ) : (
                <ul className="space-y-4">
                  {visible.map((variant) => (
                    <VariantCard
                      key={variant.id}
                      session={session}
                      variant={variant}
                      isDefault={variant.id === activeDefault}
                      onPreview={setPreview}
                    />
                  ))}
                </ul>
              )}
            </>
          )
        }}
      </Loaded>
    </section>
  )
}
