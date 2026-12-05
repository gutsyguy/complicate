import { collection, doc, onSnapshot } from 'firebase/firestore'
import { useEffect, useState } from 'react'
import { userMessage } from './errors'
import type { AppServices } from './firebase'

export type Loadable<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string }

// Pending server timestamps read as the local estimate, so new items sort correctly before the server confirms.
const SNAPSHOT_OPTIONS = { serverTimestamps: 'estimate' } as const

/**
 * Snapshot errors after sign-out are expected (the listener loses permission before it is
 * unsubscribed), so they are not shown.
 */
function reportError<T>(services: AppServices, setState: (state: Loadable<T>) => void, err: unknown) {
  if (services.auth.currentUser) setState({ status: 'error', message: userMessage(err) })
}

// Callers pass a fixed path per mount (key the component on the path if it can change).

/** Live list of a collection's documents, each with its id. Documents are shaped by the Firestore rules. */
export function useCollection<T extends { id: string }>(services: AppServices, path: string): Loadable<T[]> {
  const [state, setState] = useState<Loadable<T[]>>({ status: 'loading' })
  useEffect(() => {
    return onSnapshot(
      collection(services.db, path),
      (snapshot) =>
        setState({
          status: 'ready',
          data: snapshot.docs.map((d) => ({ id: d.id, ...d.data(SNAPSHOT_OPTIONS) }) as T),
        }),
      (err) => reportError(services, setState, err),
    )
  }, [services, path])
  return state
}

/** Live single document; `data` is null while the document doesn't exist yet. */
export function useDocument<T>(services: AppServices, path: string): Loadable<T | null> {
  const [state, setState] = useState<Loadable<T | null>>({ status: 'loading' })
  useEffect(() => {
    return onSnapshot(
      doc(services.db, path),
      (snapshot) => setState({ status: 'ready', data: snapshot.exists() ? (snapshot.data(SNAPSHOT_OPTIONS) as T) : null }),
      (err) => reportError(services, setState, err),
    )
  }, [services, path])
  return state
}
