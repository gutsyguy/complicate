import { FirebaseError } from 'firebase/app'
import { onAuthStateChanged, signInWithPopup, signOut as firebaseSignOut, type User } from 'firebase/auth'
import { useEffect, useState } from 'react'
import type { AppServices } from './firebase'

export type AuthState = { status: 'loading' } | { status: 'signedOut' } | { status: 'signedIn'; user: User }

// The user closed or replaced the popup themselves; nothing to report.
const SILENT_SIGN_IN_ERRORS = new Set(['auth/popup-closed-by-user', 'auth/cancelled-popup-request'])
const CONFIG_SIGN_IN_ERRORS = new Set(['auth/unauthorized-domain', 'auth/operation-not-allowed'])

function signInErrorMessage(err: unknown): string | null {
  const code = err instanceof FirebaseError ? err.code : ''
  if (SILENT_SIGN_IN_ERRORS.has(code)) return null
  if (code === 'auth/popup-blocked') return 'The sign-in popup was blocked. Allow popups for this page and try again.'
  if (code === 'auth/network-request-failed') return 'Network problem. Check your connection and try again.'
  if (CONFIG_SIGN_IN_ERRORS.has(code)) return 'Sign-in is misconfigured (Firebase provider or authorized domain).'
  return 'Sign-in failed. Please try again.'
}

/** Tracks the Firebase user and offers Google-only sign-in through a popup. */
export function useAuth(services: AppServices) {
  const [state, setState] = useState<AuthState>({ status: 'loading' })
  const [signingIn, setSigningIn] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(
    () =>
      onAuthStateChanged(services.auth, (user) => {
        setState(user ? { status: 'signedIn', user } : { status: 'signedOut' })
      }),
    [services.auth],
  )

  // Called straight from the click handler: an await before signInWithPopup makes browsers block the popup.
  function signIn() {
    setError(null)
    setSigningIn(true)
    signInWithPopup(services.auth, services.googleProvider)
      .catch((err: unknown) => setError(signInErrorMessage(err)))
      .finally(() => setSigningIn(false))
  }

  function signOut() {
    setError(null)
    firebaseSignOut(services.auth).catch(() => setError('Sign-out failed. Please try again.'))
  }

  return { state, signingIn, error, signIn, signOut }
}
