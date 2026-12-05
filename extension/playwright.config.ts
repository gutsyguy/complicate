import { defineConfig } from '@playwright/test'
import { WORKER_STUB_PORT } from './e2e/worker-stub.ts'

// Run through `pnpm test:e2e`: it builds dist-e2e and starts the Auth and Firestore emulators around this.
export default defineConfig({
  testDir: './e2e',
  testMatch: '*.spec.ts',
  // Each test launches its own Chrome with the extension; keep it gentle on CI machines.
  workers: process.env.CI ? 2 : 4,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { trace: 'retain-on-failure' },
  webServer: {
    command: 'node e2e/worker-stub.ts',
    url: `http://localhost:${WORKER_STUB_PORT}/health`,
    // Always a fresh stub: it is instant, and a stale one could hide a change to its behaviour.
    reuseExistingServer: false,
  },
})
