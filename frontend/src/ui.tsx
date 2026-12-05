import type { ReactNode } from 'react'
import type { Loadable } from './useFirestore'

export function ErrorText({ message }: { message: string | null | undefined }) {
  if (!message) return null
  return (
    <p role="alert" className="alert">
      {message}
    </p>
  )
}

/** Label, control and its validation message, wired together for screen readers. */
export function Field({
  id,
  label,
  error,
  hint,
  children,
  className = '',
}: {
  id: string
  label: string
  error?: string
  hint?: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children}
      {hint && !error && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
      {error && (
        <p id={`${id}-error`} role="alert" className="alert mt-1">
          {error}
        </p>
      )}
    </div>
  )
}

/** Shows a spinner line or the load error, and renders children only once the data is ready. */
export function Loaded<T>({ state, children }: { state: Loadable<T>; children: (data: T) => ReactNode }) {
  if (state.status === 'loading') return <p className="text-sm text-slate-500">Loading…</p>
  if (state.status === 'error') return <ErrorText message={`${state.message} Reload the page to try again.`} />
  return <>{children(state.data)}</>
}

export function SectionHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-4">
      <div>
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{description}</p>
      </div>
      {action}
    </div>
  )
}
