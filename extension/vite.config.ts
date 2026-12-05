import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { build, defineConfig, loadEnv, type Plugin } from 'vite'
import { buildManifest } from './manifest.config.ts'

const ROOT = import.meta.dirname
const SRC = resolve(ROOT, 'src')
// Set for a build meant to be loaded or published; plain `pnpm build` (CI) stays lenient.
const RELEASE_BUILD_FLAG = 'RELEASE_BUILD'
const RELEASE_REQUIRED_ENV = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_WORKER_URL',
  'VITE_OPTIONS_URL',
  'VITE_GOOGLE_OAUTH_CLIENT_ID',
  'VITE_EXTENSION_PUBLIC_KEY',
]

function assertReleaseEnv(env: Record<string, string>) {
  const missing = RELEASE_REQUIRED_ENV.filter((name) => !env[name])
  if (missing.length > 0) throw new Error(`Release build is missing ${missing.join(', ')}. Set them in extension/.env.local.`)
  if (new URL(env.VITE_WORKER_URL).protocol !== 'https:') throw new Error('VITE_WORKER_URL must be https for a release build.')
}

/** Emits manifest.json, then builds the content script as one self-contained IIFE (content scripts can't import chunks). */
function extensionPlugin(mode: string, env: Record<string, string>): Plugin {
  let outDir = ''
  return {
    name: 'complicate-extension',
    configResolved(config) {
      outDir = config.build.outDir
    },
    generateBundle() {
      const { version } = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as { version: string }
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify(buildManifest(env, version), null, 2) })
    },
    async closeBundle() {
      await build({
        configFile: false,
        mode,
        envDir: ROOT,
        logLevel: 'warn',
        build: {
          outDir,
          emptyOutDir: false,
          lib: { entry: resolve(SRC, 'content/index.ts'), formats: ['iife'], name: 'complicateContent', fileName: () => 'content.js' },
        },
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ROOT, 'VITE_')
  if (process.env[RELEASE_BUILD_FLAG] === '1') assertReleaseEnv(env)
  return {
    root: SRC,
    envDir: ROOT,
    base: './',
    plugins: [react(), extensionPlugin(mode, env)],
    build: {
      // The e2e build talks to the emulators, so it never shares a folder with a loadable build.
      outDir: resolve(ROOT, mode === 'e2e' ? 'dist-e2e' : 'dist'),
      emptyOutDir: true,
      rolldownOptions: {
        input: { popup: resolve(SRC, 'popup/index.html'), background: resolve(SRC, 'background/index.ts') },
        output: { entryFileNames: '[name].js' },
      },
    },
    test: { root: ROOT, include: ['src/**/*.test.ts'] },
  }
})
