import { FirebaseError } from 'firebase/app'
import { UserFacingError } from './api'

const GENERIC_ERROR = 'Something went wrong. Please try again.'

/** A Firestore write that has not been acknowledged in time; it may still land when the connection returns. */
export class SaveTimeoutError extends UserFacingError {
  name = 'SaveTimeoutError'
  constructor() {
    super('Not saved yet: still syncing. Your change will be saved when the connection returns.')
  }
}

// Firestore error codes worth explaining; anything else gets the generic message.
const FIRESTORE_MESSAGES: Record<string, string> = {
  'permission-denied': 'The server refused this change. Check the values and try again.',
  unavailable: 'Could not reach the server. Check your connection and try again.',
  'deadline-exceeded': 'The server took too long to answer. Please try again.',
}

/** Turns any failure into a message for the user; unexpected errors are logged for debugging. */
export function userMessage(err: unknown): string {
  if (err instanceof UserFacingError) return err.message
  if (err instanceof FirebaseError && err.code in FIRESTORE_MESSAGES) return FIRESTORE_MESSAGES[err.code]
  console.error(err)
  return GENERIC_ERROR
}
