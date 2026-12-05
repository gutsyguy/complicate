import { initializeApp } from 'firebase/app'
import { type Auth, connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential } from 'firebase/auth'
import { connectFirestoreEmulator, type Firestore, getFirestore } from 'firebase/firestore'

export interface AppServices {
  auth: Auth
  db: Firestore
  googleProvider: GoogleAuthProvider
  workerUrl: string
}

export type AppConfig = { ok: true; services: AppServices } | { ok: false; error: string }

// Only `vite --mode e2e` (used by the Playwright tests) talks to the local emulators, so a
// normal build can never point at localhost. Ports match firebase/firebase.json.
const USE_EMULATORS = import.meta.env.MODE === 'e2e'
const AUTH_EMULATOR_URL = 'http://localhost:9099'
const FIRESTORE_EMULATOR_HOST = 'localhost'
const FIRESTORE_EMULATOR_PORT = 8080

/**
 * Lets Playwright sign in as a Google user without the popup: the Auth emulator accepts an
 * unsigned JSON id token, and the session still has the google.com provider the rules require.
 */
function exposeE2eSignIn(auth: Auth) {
  Object.assign(window, {
    e2eSignIn: (email: string) =>
      signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true }))),
  })
}

/** Builds the Firebase services, or explains which config is missing instead of throwing at import time. */
function loadConfig(): AppConfig {
  const missing: string[] = []
  const readEnv = (name: keyof ImportMetaEnv & string): string => {
    const value: unknown = import.meta.env[name]
    if (typeof value === 'string' && value !== '') return value
    missing.push(name)
    return ''
  }
  const apiKey = readEnv('VITE_FIREBASE_API_KEY')
  const authDomain = readEnv('VITE_FIREBASE_AUTH_DOMAIN')
  const projectId = readEnv('VITE_FIREBASE_PROJECT_ID')
  const workerUrl = readEnv('VITE_WORKER_URL')
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Missing ${missing.join(', ')}. Copy frontend/.env.example to frontend/.env.local and fill it in.`,
    }
  }

  const app = initializeApp({ apiKey, authDomain, projectId })
  const auth = getAuth(app)
  const db = getFirestore(app)
  if (USE_EMULATORS) {
    connectAuthEmulator(auth, AUTH_EMULATOR_URL, { disableWarnings: true })
    connectFirestoreEmulator(db, FIRESTORE_EMULATOR_HOST, FIRESTORE_EMULATOR_PORT)
    exposeE2eSignIn(auth)
  }
  const googleProvider = new GoogleAuthProvider()
  // Always show the account chooser, so signing out and back in can switch accounts.
  googleProvider.setCustomParameters({ prompt: 'select_account' })
  return { ok: true, services: { auth, db, googleProvider, workerUrl } }
}

export const appConfig = loadConfig()
