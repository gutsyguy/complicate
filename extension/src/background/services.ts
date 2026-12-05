import { type FirebaseApp, initializeApp } from 'firebase/app'
import {
  type Auth,
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  signInWithCredential,
  type User,
} from 'firebase/auth/web-extension'
import { connectFirestoreEmulator, type Firestore, getFirestore } from 'firebase/firestore/lite'
import { type ExtensionConfig, loadConfig, USE_EMULATORS } from './config'
import { SignedOutError, UserFacingError } from './errors'

// Ports match firebase/firebase.json.
const AUTH_EMULATOR_URL = 'http://localhost:9099'
const FIRESTORE_EMULATOR_HOST = 'localhost'
const FIRESTORE_EMULATOR_PORT = 8080

export interface Services {
  app: FirebaseApp
  auth: Auth
  db: Firestore
  config: ExtensionConfig
}

let services: Services | undefined

/**
 * Created on first use after each service-worker start. The session itself lives in IndexedDB
 * (web-extension auth persistence), so a restarted worker is still signed in.
 */
export function getServices(): Services {
  if (services) return services
  const loaded = loadConfig()
  if (!loaded.ok) throw new UserFacingError(`The extension is missing its configuration (${loaded.missing.join(', ')}).`)
  const app = initializeApp(loaded.config.firebase)
  // Auth first: Firestore takes its token from the app's auth component.
  const auth = getAuth(app)
  const db = getFirestore(app)
  if (USE_EMULATORS) {
    connectAuthEmulator(auth, AUTH_EMULATOR_URL, { disableWarnings: true })
    connectFirestoreEmulator(db, FIRESTORE_EMULATOR_HOST, FIRESTORE_EMULATOR_PORT)
  }
  services = { app, auth, db, config: loaded.config }
  return services
}

/** The signed-in user once the persisted session has loaded; null when signed out. */
export async function currentUser(): Promise<User | null> {
  const { auth } = getServices()
  await auth.authStateReady()
  return auth.currentUser
}

export async function requireUser(): Promise<User> {
  const user = await currentUser()
  if (!user) throw new SignedOutError()
  return user
}

/**
 * Lets Playwright sign in as a Google user without the Chrome account flow: the Auth emulator accepts an
 * unsigned JSON id token. Mirrors frontend/src/firebase.ts. USE_EMULATORS is a compile-time constant, so
 * production builds drop this (scripts/check-manifest.mjs verifies that).
 */
export function exposeE2eSignIn() {
  if (!USE_EMULATORS) return
  Object.assign(globalThis, {
    e2eSignIn: async (email: string): Promise<string> => {
      const credential = GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true }))
      return (await signInWithCredential(getServices().auth, credential)).user.uid
    },
  })
}
