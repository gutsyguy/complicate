import { type ReactNode, useState } from 'react'
import { ErrorText } from '../ui'
import { useAction } from '../useAction'

/** What the list is editing: nothing, a new entry (with its pre-picked id), or an existing one. */
export type Editing = { mode: 'none' } | { mode: 'new'; id: string } | { mode: 'edit'; id: string }

/**
 * Shared list behaviour for Experience and Education: one entry is edited at a time, and
 * deleting asks for confirmation inline.
 */
export function EntryList<T extends { id: string }>({
  items,
  emptyText,
  addLabel,
  newId,
  renderSummary,
  renderForm,
  onDelete,
}: {
  items: T[]
  emptyText: string
  addLabel: string
  newId: () => string
  renderSummary: (item: T) => ReactNode
  renderForm: (editing: Exclude<Editing, { mode: 'none' }>, existing: T | undefined, close: () => void) => ReactNode
  onDelete: (item: T) => Promise<void>
}) {
  const [editing, setEditing] = useState<Editing>({ mode: 'none' })
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null)
  const remove = useAction()
  // Closes only the form this render opened. A save resolves when the server confirms, after the entry already
  // shows from Firestore's local cache, so the user may have opened another form (even Edit on that same entry).
  const close = () => setEditing((current) => (current === editing ? { mode: 'none' } : current))

  return (
    <div className="space-y-3">
      {editing.mode === 'new' ? (
        <div className="card">{renderForm(editing, undefined, close)}</div>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setEditing({ mode: 'new', id: newId() })}>
          {addLabel}
        </button>
      )}
      <ErrorText message={remove.error} />
      {items.length === 0 && editing.mode !== 'new' && <p className="text-sm text-slate-500">{emptyText}</p>}
      <ul className="space-y-3">
        {items.map((item) => (
          <li key={item.id} className="card">
            {editing.mode === 'edit' && editing.id === item.id ? (
              renderForm(editing, item, close)
            ) : (
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">{renderSummary(item)}</div>
                <div className="flex shrink-0 gap-2">
                  {confirmingDelete === item.id ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={remove.pending}
                        onClick={() => void remove.run(() => onDelete(item)).then(() => setConfirmingDelete(null))}
                      >
                        {remove.pending ? 'Deleting…' : 'Confirm delete'}
                      </button>
                      <button type="button" className="btn" onClick={() => setConfirmingDelete(null)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="btn" onClick={() => setEditing({ mode: 'edit', id: item.id })}>
                        Edit
                      </button>
                      <button type="button" className="btn btn-danger" onClick={() => setConfirmingDelete(item.id)}>
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Save / Cancel row shared by the entry forms. */
export function FormActions({ pending, onCancel }: { pending: boolean; onCancel: () => void }) {
  return (
    <div className="flex gap-2">
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? 'Saving…' : 'Save'}
      </button>
      <button type="button" className="btn" onClick={onCancel}>
        Cancel
      </button>
    </div>
  )
}
