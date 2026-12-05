// The e2e app server's own port, separate from the dev server's 5173: Playwright may reuse a server already
// listening on its URL, and a dev server there (not in e2e mode, no emulators) would fail every test.
export const E2E_PORT = 5174
export const E2E_ORIGIN = `http://localhost:${E2E_PORT}`
