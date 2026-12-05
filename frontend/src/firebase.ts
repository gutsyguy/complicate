import { initializeApp } from 'firebase/app'
import { type Auth, getAuth, GoogleAuthProvider } from 'firebase/auth'

export interface AppServices {
  auth: Auth
  googleProvider: GoogleAuthProvider
  workerUrl: string
}

export type AppConfig = { ok: true; services: AppServices } | { ok: false; error: string }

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
  const googleProvider = new GoogleAuthProvider()
  // Always show the account chooser, so signing out and back in can switch accounts.
  googleProvider.setCustomParameters({ prompt: 'select_account' })
  return { ok: true, services: { auth: getAuth(app), googleProvider, workerUrl } }
}

export const appConfig = loadConfig()
