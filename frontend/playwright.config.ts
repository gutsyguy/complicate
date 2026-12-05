import { defineConfig, devices } from '@playwright/test'

// Run through `pnpm test:e2e`, which starts the Auth and Firestore emulators around this.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // e2e mode loads .env.e2e and connects the app to the emulators.
    command: 'pnpm exec vite --mode e2e',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
  },
})
