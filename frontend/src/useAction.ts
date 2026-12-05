import { useState } from 'react'
import { NotSignedInError } from './api'
import { userMessage } from './errors'

/** Runs one user action at a time, tracking its pending state and a user-facing error. */
export function useAction(onSessionExpired?: () => void) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(action: () => Promise<void>): Promise<boolean> {
    setPending(true)
    setError(null)
    try {
      await action()
      return true
    } catch (err) {
      if (err instanceof NotSignedInError) onSessionExpired?.()
      setError(userMessage(err))
      return false
    } finally {
      setPending(false)
    }
  }

  return { pending, error, run, clearError: () => setError(null) }
}
