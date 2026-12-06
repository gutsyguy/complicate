import type { User } from 'firebase/auth'
import { useState } from 'react'
import type { AppServices } from '../firebase'
import {
  type Application,
  type ApplicationAttempt,
  type ApplicationStatus,
  APPLICATION_STATUSES,
  applicationsPath,
  attemptsPath,
  isKeyOf,
  type RecordedAnswer,
  type RecordedResume,
  resolveAttempt,
  resumesPath,
  type ResumeVariant,
} from '../profile'
import { useAction } from '../useAction'
import { useCollection } from '../useFirestore'
import { ErrorText, Field, Loaded, SectionHeader } from '../ui'
import { ResumePreview } from './ResumePreview'

const ALL_STATUSES = 'all'
const SAFE_LINK = /^https:\/\//
const ANSWER_STATE_TEXT: Record<Exclude<RecordedAnswer['state'], 'answered'>, string> = {
  unanswered: 'Not answered',
  declined: 'Declined',
}
const STATUS_CHIP_CLASSES: Record<ApplicationStatus, string> = {
  submitted: 'text-emerald-700 dark:text-emerald-300',
  needs_confirmation: 'text-amber-700 dark:text-amber-300',
  not_submitted: 'text-slate-500',
}

interface Session {
  services: AppServices
  user: User
  onSessionExpired: () => void
}

const millisOf = (timestamp: { toMillis(): number } | null) => timestamp?.toMillis() ?? 0
const dateText = (timestamp: { toDate(): Date } | null) => timestamp?.toDate().toLocaleDateString() ?? 'Just now'

function StatusChip({ status }: { status: ApplicationStatus }) {
  return <span className={`chip ${STATUS_CHIP_CLASSES[status]}`}>{APPLICATION_STATUSES[status]}</span>
}

/** Values are only stored for questions Complicate recognizes as non-sensitive; others show their state. */
function AnswerList({ answers }: { answers: RecordedAnswer[] }) {
  if (answers.length === 0) return <p className="text-sm text-slate-500">No answers recorded.</p>
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
      {answers.map((answer, index) => (
        <div key={index} className="contents">
          <dt className="text-slate-500">{answer.label}</dt>
          <dd className="break-words">
            {answer.state === 'answered' ? (answer.value ?? 'Answered') : ANSWER_STATE_TEXT[answer.state]}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function ResumeLine({
  session,
  resume,
  variantNames,
}: {
  session: Session
  resume: RecordedResume
  variantNames: ReadonlyMap<string, string>
}) {
  const [previewing, setPreviewing] = useState(false)
  if (resume.match === 'none') return <p className="text-sm">No resume was attached.</p>
  if (resume.match === 'unknown') {
    return (
      <p className="text-sm">
        A file Complicate didn't attach was sent{resume.filename ? ` (${resume.filename})` : ''}; the exact file isn't stored.
      </p>
    )
  }
  const variantName = variantNames.get(resume.variantId)
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>
          {variantName ? `${variantName}: ` : ''}
          {resume.filename}
        </span>
        <button type="button" className="btn" aria-expanded={previewing} onClick={() => setPreviewing((open) => !open)}>
          {previewing ? 'Hide preview' : 'Preview resume'}
        </button>
      </div>
      {previewing && (
        <ResumePreview
          key={resume.fileId}
          services={session.services}
          fileId={resume.fileId}
          sha256={resume.sha256}
          filename={resume.filename}
          onSessionExpired={session.onSessionExpired}
        />
      )}
    </div>
  )
}

function AttemptView({
  session,
  application,
  attempt,
  number,
  variantNames,
}: {
  session: Session
  application: Application
  attempt: ApplicationAttempt
  number: number
  variantNames: ReadonlyMap<string, string>
}) {
  const { pending, error, run } = useAction(session.onSessionExpired)
  const resolve = (status: 'submitted' | 'not_submitted') =>
    run(() => resolveAttempt(session.services, session.user.uid, application, attempt.id, status))
  return (
    <section aria-label={`Attempt ${number}`} className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-800">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-medium">Attempt {number}</h4>
        <span className="text-sm text-slate-500">{dateText(attempt.clickedAt)}</span>
        <StatusChip status={attempt.status} />
      </div>
      {attempt.status === 'needs_confirmation' && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>The job site's confirmation wasn't seen. Did this application go through?</span>
          <button type="button" className="btn" disabled={pending} onClick={() => void resolve('submitted')}>
            Mark submitted
          </button>
          <button type="button" className="btn" disabled={pending} onClick={() => void resolve('not_submitted')}>
            Mark not submitted
          </button>
        </div>
      )}
      <ErrorText message={error} />
      <ResumeLine session={session} resume={attempt.resume} variantNames={variantNames} />
      <AnswerList answers={attempt.answers ?? []} />
    </section>
  )
}

/** Mounted only when a card is expanded, so the list itself never loads attempts or files. */
function ApplicationDetails({
  session,
  application,
  variantNames,
}: {
  session: Session
  application: Application
  variantNames: ReadonlyMap<string, string>
}) {
  const attempts = useCollection<ApplicationAttempt>(session.services, attemptsPath(session.user.uid, application.id))
  return (
    <div className="space-y-3">
      {application.description ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium">Job description</summary>
          {/* Plain text from the posting; never rendered as HTML. */}
          <p className="mt-2 text-sm whitespace-pre-wrap">{application.description}</p>
        </details>
      ) : (
        <p className="text-sm text-slate-500">The posting had no description to save.</p>
      )}
      <Loaded state={attempts}>
        {(items) =>
          [...items]
            .sort((a, b) => millisOf(a.clickedAt) - millisOf(b.clickedAt))
            .map((attempt, index) => (
              <AttemptView
                key={attempt.id}
                session={session}
                application={application}
                attempt={attempt}
                number={index + 1}
                variantNames={variantNames}
              />
            ))
        }
      </Loaded>
    </div>
  )
}

function ApplicationCard({
  session,
  application,
  variantNames,
}: {
  session: Session
  application: Application
  variantNames: ReadonlyMap<string, string>
}) {
  const [open, setOpen] = useState(false)
  const title = application.role || 'Untitled role'
  return (
    <article aria-label={`${title} at ${application.company || application.companySlug}`} className="card space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">{title}</h3>
          <p className="text-sm text-slate-500">
            {application.company || application.companySlug} · {dateText(application.latest.clickedAt)}
            {SAFE_LINK.test(application.jobUrl) && (
              <>
                {' · '}
                <a href={application.jobUrl} target="_blank" rel="noreferrer" className="underline">
                  Job posting
                </a>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusChip status={application.latest.status} />
          <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            {open ? 'Hide details' : 'Details'}
          </button>
        </div>
      </div>
      {open && <ApplicationDetails session={session} application={application} variantNames={variantNames} />}
    </article>
  )
}

export function ApplicationsSection({ services, user, onSessionExpired }: Session) {
  const session: Session = { services, user, onSessionExpired }
  const applications = useCollection<Application>(services, applicationsPath(user.uid))
  const variants = useCollection<ResumeVariant>(services, resumesPath(user.uid))
  const [status, setStatus] = useState<ApplicationStatus | typeof ALL_STATUSES>(ALL_STATUSES)
  const [search, setSearch] = useState('')
  // Names are a nicety: while variants load (or if they fail), the filename alone is shown.
  const variantNames: ReadonlyMap<string, string> = new Map(
    variants.status === 'ready' ? variants.data.map((variant) => [variant.id, variant.name]) : [],
  )

  return (
    <section>
      <SectionHeader
        title="Applications"
        description="Applications you submitted with Complicate: the job, your answers and the exact resume sent."
      />
      <div className="mb-4 flex flex-wrap gap-4">
        <Field id="application-status" label="Status">
          <select
            id="application-status"
            className="input"
            value={status}
            onChange={(event) => {
              const value = event.target.value
              setStatus(isKeyOf(APPLICATION_STATUSES, value) ? value : ALL_STATUSES)
            }}
          >
            <option value={ALL_STATUSES}>All</option>
            {Object.entries(APPLICATION_STATUSES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field id="application-search" label="Search" className="min-w-48 flex-1">
          <input
            id="application-search"
            type="search"
            className="input"
            placeholder="Company or role"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </Field>
      </div>
      <Loaded state={applications}>
        {(items) => {
          if (items.length === 0) {
            return <p className="text-sm text-slate-500">No applications yet. Submit one that Complicate filled and it appears here.</p>
          }
          const query = search.trim().toLowerCase()
          const visible = items
            .filter((application) => status === ALL_STATUSES || application.latest.status === status)
            .filter((application) => !query || `${application.company} ${application.role}`.toLowerCase().includes(query))
            .sort((a, b) => millisOf(b.latest.clickedAt) - millisOf(a.latest.clickedAt))
          if (visible.length === 0) return <p className="text-sm text-slate-500">No applications match.</p>
          return (
            <div className="space-y-3">
              {visible.map((application) => (
                <ApplicationCard key={application.id} session={session} application={application} variantNames={variantNames} />
              ))}
            </div>
          )
        }}
      </Loaded>
    </section>
  )
}
