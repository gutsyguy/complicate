import { defineConfig, devices } from '@playwright/test'
import { E2E_ORIGIN, E2E_PORT } from './e2e/origin.ts'

// Run through `pnpm test:e2e`, which starts the Auth and Firestore emulators around this.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: E2E_ORIGIN,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // e2e mode loads .env.e2e and connects the app to the emulators.
    command: `pnpm exec vite --mode e2e --port ${E2E_PORT}`,
    url: E2E_ORIGIN,
    reuseExistingServer: !process.env.CI,
  },
})
