import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'

// Set by `pnpm run deploy`. Plain `pnpm run build` (CI) stays lenient: the app then shows a config error.
const DEPLOY_BUILD_FLAG = 'DEPLOY_BUILD'
const REQUIRED_APP_ENV = ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_PROJECT_ID', 'VITE_WORKER_URL']
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1'])

/** Fails a deploy build that would ship a broken site: missing config, or a Worker URL that isn't public HTTPS. */
function assertDeployableEnv(mode: string) {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const missing = REQUIRED_APP_ENV.filter((name) => !env[name])
  if (missing.length > 0) {
    throw new Error(`Deploy build is missing ${missing.join(', ')}. Set them in frontend/.env.production.local.`)
  }
  let workerUrl: URL
  try {
    workerUrl = new URL(env.VITE_WORKER_URL)
  } catch {
    throw new Error('VITE_WORKER_URL is not a valid URL.')
  }
  if (workerUrl.protocol !== 'https:' || LOCAL_HOSTNAMES.has(workerUrl.hostname)) {
    throw new Error(`VITE_WORKER_URL must be the deployed Worker's https URL, not ${workerUrl.origin}.`)
  }
}

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  if (command === 'build' && process.env[DEPLOY_BUILD_FLAG] === '1') assertDeployableEnv(mode)
  return {
    plugins: [
      react(),
      babel({ presets: [reactCompilerPreset()] }),
      tailwindcss(),
    ],
    // A fixed origin: it must match the Worker's ALLOWED_ORIGIN and Firebase's authorized domains,
    // so fail instead of silently moving to another port.
    server: { host: 'localhost', port: 5173, strictPort: true },
  }
})
