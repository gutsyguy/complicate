import { FirebaseError } from 'firebase/app'
import { getIdToken, GoogleAuthProvider, signInWithCredential, signOut as firebaseSignOut } from 'firebase/auth/web-extension'
import { SignedOutError, UserFacingError } from './errors'
import { getServices, requireUser } from './services'

const HTTP_UNAUTHORIZED = 401
// Firebase rejects a revoked or stale Google access token with these codes; a fresh token fixes it.
const STALE_GOOGLE_TOKEN_CODES = new Set(['auth/invalid-credential', 'auth/invalid-idp-response'])

const MAX_CHROME_ERROR_LENGTH = 200

async function chromeAccessToken(interactive: boolean): Promise<string> {
  try {
    const { token } = await chrome.identity.getAuthToken({ interactive })
    if (!token) throw new Error('Chrome returned no token.')
    return token
  } catch (err) {
    // Chrome's reason (e.g. "bad client id", "The user did not approve access.") is about the OAuth setup,
    // never profile data, and is what's needed to fix a failing sign-in, so it is shown.
    const reason = err instanceof Error ? err.message.slice(0, MAX_CHROME_ERROR_LENGTH) : ''
    const summary = interactive ? 'Google sign-in was cancelled or failed.' : 'Not signed in to Chrome.'
    throw new UserFacingError(reason ? `${summary} (${reason})` : summary)
  }
}

/**
 * Signs in with the Google account of the Chrome profile (chrome.identity), then exchanges that token for a
 * Firebase session with the google.com provider, which the Firestore rules and the Worker require.
 */
export async function signIn(): Promise<void> {
  const { auth } = getServices()
  const token = await chromeAccessToken(true)
  try {
    await signInWithCredential(auth, GoogleAuthProvider.credential(null, token))
  } catch (err) {
    if (!(err instanceof FirebaseError && STALE_GOOGLE_TOKEN_CODES.has(err.code))) throw err
    // Chrome cached a token Google no longer accepts: drop it and retry once with a fresh one.
    await chrome.identity.removeCachedAuthToken({ token })
    await signInWithCredential(auth, GoogleAuthProvider.credential(null, await chromeAccessToken(true)))
  }
}

export async function signOut(): Promise<void> {
  const { auth } = getServices()
  try {
    const { token } = await chrome.identity.getAuthToken({ interactive: false })
    if (token) await chrome.identity.removeCachedAuthToken({ token })
  } catch {
    // No cached Chrome token (or signed in some other way, as in the e2e build): nothing to clear.
  }
  await firebaseSignOut(auth)
}

/** A GET to the Worker with the user's ID token; on a 401 the token is refreshed and the call retried once. */
export async function workerGet(path: string): Promise<Response> {
  const { config } = getServices()
  const user = await requireUser()
  const get = async (forceRefresh: boolean) => {
    const token = await getIdToken(user, forceRefresh)
    try {
      return await fetch(`${config.workerUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } })
    } catch {
      throw new UserFacingError('Could not reach the resume server. Check your connection and try again.')
    }
  }
  let response = await get(false)
  if (response.status === HTTP_UNAUTHORIZED) response = await get(true)
  if (response.status === HTTP_UNAUTHORIZED) throw new SignedOutError()
  return response
}
