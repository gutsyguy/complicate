/** Build-time configuration (see .env.example). Missing values surface as a popup error, never a crash. */
export interface ExtensionConfig {
  firebase: { apiKey: string; authDomain: string; projectId: string }
  workerUrl: string
  optionsUrl: string
}

export type ConfigResult = { ok: true; config: ExtensionConfig } | { ok: false; missing: string[] }

/** Only `vite build --mode e2e` talks to the local emulators; the check is a compile-time constant. */
export const USE_EMULATORS = import.meta.env.MODE === 'e2e'
/** Where "Edit profile" opens: the hosted options page. */
export const OPTIONS_URL = import.meta.env.VITE_OPTIONS_URL

export function loadConfig(): ConfigResult {
  const values = {
    VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY,
    VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    VITE_WORKER_URL: import.meta.env.VITE_WORKER_URL,
    VITE_OPTIONS_URL: import.meta.env.VITE_OPTIONS_URL,
  }
  const missing = Object.entries(values)
    .filter(([, value]) => typeof value !== 'string' || value === '')
    .map(([name]) => name)
  if (missing.length > 0) return { ok: false, missing }
  return {
    ok: true,
    config: {
      firebase: {
        apiKey: values.VITE_FIREBASE_API_KEY,
        authDomain: values.VITE_FIREBASE_AUTH_DOMAIN,
        projectId: values.VITE_FIREBASE_PROJECT_ID,
      },
      workerUrl: values.VITE_WORKER_URL.replace(/\/+$/, ''),
      optionsUrl: values.VITE_OPTIONS_URL,
    },
  }
}
