import { FirebaseError } from 'firebase/app'

/** An error whose message is safe and meant for the user. Anything else becomes a fixed generic message. */
export class UserFacingError extends Error {
  name = 'UserFacingError'
}

export class SignedOutError extends UserFacingError {
  name = 'SignedOutError'
  constructor() {
    super('Sign in again to continue.')
  }
}

const GENERIC_ERROR = 'Something went wrong. Please try again.'

// Firebase codes worth explaining. Raw Firebase messages can include document paths, so they are never shown.
const FIREBASE_MESSAGES: Record<string, string> = {
  'permission-denied': 'Your profile could not be read. Sign in again and retry.',
  unauthenticated: 'Sign in again to continue.',
  unavailable: 'Could not reach the server. Check your connection and try again.',
  'deadline-exceeded': 'The server took too long to answer. Please try again.',
  'auth/network-request-failed': 'Could not reach Google. Check your connection and try again.',
  'auth/user-disabled': 'This account is disabled.',
}

/** Maps any failure to a fixed message. Never forwards or logs the raw error (it may contain profile data). */
export function toUserMessage(err: unknown): string {
  if (err instanceof UserFacingError) return err.message
  if (err instanceof FirebaseError && err.code in FIREBASE_MESSAGES) return FIREBASE_MESSAGES[err.code]
  return GENERIC_ERROR
}
