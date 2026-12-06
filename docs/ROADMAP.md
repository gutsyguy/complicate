# Roadmap: Job auto-fill extension

## Context
Typing the same data into every job application is slow. The goal is a Chrome extension that stores a candidate's data once, fills application forms on Ashby, Greenhouse and Lever, and leaves the candidate to review and press Submit. Every application, its answers and the exact resume version sent are kept for later. Candidates keep resume variants per job subfield (e.g. "Mobile", "Backend"), each with version history, and choose which one to send.

**Decisions:** Firestore + Firebase Auth · backend on Cloudflare Workers, rewritten in TypeScript · fill, then the user clicks Submit (never auto-submit) · Ashby, Greenhouse and Lever in v1.

This is a roadmap of chunks, not an implementation plan. Each milestone ends in something usable and testable. It has been revised after reviews for edge cases, unintended behaviour and overengineering.

## What exists today
- `worker/`: TypeScript Cloudflare Worker for authenticated resume upload and download in R2. It replaced the Go backend (removed once the Worker matched its upload behaviour).
- `frontend/`: Vite + React + TS template. It becomes the extension's options page, so there is no separate web app.
- `.github/workflows/`: CI for the Worker, Firestore rules, frontend and extension.
- `extension/`: the MV3 extension: sign-in, popup and the Ashby adapter (M2 and M3; see `extension/README.md`). M1 now includes eligibility, self-ID and preferences.
- M4 Greenhouse and Lever adapters, with recorded-form e2e tests (fill, user edit, Submit capture, confirmation by navigation, Greenhouse iframe embed). Greenhouse's legacy server-rendered form is no longer served (every `boards.greenhouse.io` URL redirects to the new boards), so only the current form is supported. Pending: one live dry run per site.
- M5 application history (Ashby): Submit capture, the local sync queue, the previous-application warning, and the options page's Applications tab with an inline preview of the resume sent (instead of a download). Answer values are kept only for recognized, non-sensitive questions. Pending: one live dry run to confirm Ashby's success selector.

## Architecture
```
Chrome extension (MV3)
 ├─ options page (React)   profile · resumes · history
 ├─ popup                  resume picker · Fill button · status
 ├─ content scripts        one adapter per ATS
 └─ service worker         auth, Firestore, backend calls
        │                        │
     Firestore              Cloudflare Worker ── R2
  (per-user rules)     (resume upload/download only)
```
- **Serverless hosting: Cloudflare Workers.** The free plan allows 100K requests a day with a 10 ms CPU limit per request; extra requests are rejected until the next day. R2 is attached as a binding, so the Worker needs no R2 access keys. Check current limits before building.
- The extension reads and writes the user's own Firestore data directly. Rules allow only `request.auth.uid == uid`. This replaces hand-written CRUD endpoints.
- The Worker stays small: authenticated resume upload, download and delete. It verifies the Firebase ID token against Google's public keys (signature, expiry, issuer, audience) and takes `uid` from it. Downloads stream through the Worker, so no presigned URLs are needed.

## Milestones

### M0: Foundations (blocks everything)
- Firebase project, Firestore, Google sign-in.
- Auth stays on Firebase Auth with Google as the only provider (Clerk was considered: its Firebase integration is deprecated, and extension OAuth would need a hosted sync site). Google-only is enforced in the Worker and the Firestore rules, not just the console.
- Firestore rules (owner-only, basic field checks) with emulator tests in CI.
- Worker in `worker/` (TypeScript, Wrangler): token verification, upload and download with objects keyed under the user. Port the Go behaviour: 10 MB limit, content type detected from the file bytes, random keys, and sanitized errors.
- Spike first: confirm a 10 MB upload and token verification fit within the 10 ms CPU limit. File hashes are computed in the extension to save CPU.
- Deploy with Wrangler, using a local R2 simulation for development. Remove `backend/`, its CI job and its Dependabot entry only after the Worker passes the same upload tests.
- **Done when:** a signed-in user can upload and download their own file, cannot touch another user's, and anonymous calls are rejected.

### M1: Profile and resume library (options page)
- Profile, education, experience/projects, preferences, eligibility per country, and self-identification. Self-ID is optional, and missing means "decline".
- Resume **variants** (name + subfield label) with immutable **versions** (R2 key, filename, file hash, date). Updating a resume adds a version. Versions referenced by any application can only be archived, never deleted.
- Users can mark one variant as the default.
- **Done when:** a full profile round-trips, and a user has two variants with several versions, each downloadable.

### M2: Extension shell and auth
- MV3 in `extension/` (TypeScript, Vite build).
- Sign-in via `chrome.identity` → Firebase. The service worker is stateless; token refresh on 401 retries once.
- **Permissions fixed now:** content scripts only on `jobs.ashbyhq.com`, `boards.greenhouse.io`, `job-boards.greenhouse.io`, `jobs.lever.co` (`all_frames` for embeds). Company-domain embeds use optional permissions requested at runtime. CI checks the manifest.
- Popup resume picker defaults to the last-used or default variant, always visible before filling.
- Eligibility and self-ID are fetched only when the user clicks Fill and kept in memory only. They are never written to `chrome.storage.local`.
- **Done when:** sign-in survives a service-worker restart and token expiry, and the extension injects nothing outside the allow-list.

### M3: Form engine and Ashby adapter (riskiest chunk)
- Adapter interface: detect that the page is an application form → extract fields (label, type, required, options) → fill → read final values → detect confirmation.
- Fill only when the user clicks Fill. Fill only empty fields; never refill a field the user changed.
- Re-run extraction when new fields appear (conditional or multi-step sections).
- Setters that work on React inputs (native setter plus events) and click-based fallbacks for custom comboboxes and dropzones. A field counts as filled only if the value survives a re-render. Start with a spike on the file upload.
- **Matcher:** per-ATS label dictionary plus normalized exact matching. Legal questions (authorization, sponsorship, relocation and similar) fill only from an exact or curated mapping for the matching country. Otherwise the field is **left empty and highlighted**. Self-ID fills only from a stored value or an explicit "decline" option.
- A resume attach failure is non-fatal: the field is flagged with a retry.
- Summary panel lists filled fields and fields needing attention.
- **Done when:** on the Notion Ashby form (saved with its scripts, plus one live dry run without submitting), every required field is filled or flagged. Negated-wording and conditional-field fixtures pass.

### M4: Greenhouse and Lever adapters
- Implement the M3 interface, add wording to the dictionary, and define each site's confirmation signal. Include an iframe-embed fixture.
- **Done when:** each site passes the same checks as Ashby.

### M5: Application history
- One record per job, keyed by `(ats, company, ATS job ID)`, with attempt numbers for re-applying. A warning appears for a previous application, never a block.
- Answers are recorded **at Submit** (final values after any user edits), with each question's label. Eligibility and self-ID answers are stored only as "filled" or "declined". The record keeps the resume **version** ID and checks the attached file's hash against it; on a mismatch the resume is marked as unknown.
- Status: `draft` → `submitted` only on the ATS confirmation signal. A click without confirmation becomes `needs_confirmation`, which the user resolves in the options page.
- Writes go through a local queue, so they sync when back online and are never lost.
- Options page: list and filter applications, view answers, and download the exact resume version sent.
- **Done when:** editing a field and swapping the file before Submit shows the true final values in history, and a blocked submit is not recorded as submitted.

### M6: Release
- Privacy policy, a "delete my account" flow (Firestore data plus R2 files), and error reporting with no personal data from the first day.
- Use it as an unpacked extension first, then publish to the Chrome Web Store.

### Backlog (post-v1)
- AI-drafted free-text answers. Only experience text is sent; job descriptions are treated as untrusted; opt-in; always reviewed.
- Data export, reusing past free-text answers, auto-picking a resume by job title, and a standalone web dashboard.

## Order and parallelism
M0 → (M1 ∥ M2) → M3 → M4 → M5 → M6. M5's data model can start alongside M4.

## Cross-cutting rules
- **Design for failure:** errors surface to the user, retries only on idempotent calls, nothing silently dropped, and the page is left untouched when an adapter fails.
- **Never guess:** an unknown or ambiguous answer means empty and highlighted.
- **Sensitive data:** eligibility and self-ID are never logged, never cached on disk, and never sent to third parties.
- **Don't change what works:** keep the Go backend until the Worker matches its behaviour, and reuse the existing R2 bucket.

## Verification
- **Rules and Worker:** integration tests on the Firestore emulator (owner-only access, archived versions) and the local Workers runtime (auth on upload and download, size limit, cross-user access denied).
- **Adapters:** end-to-end Playwright tests with the unpacked extension loaded against saved Ashby, Greenhouse and Lever pages (with their JS), covering fill, user edit, Submit capture and the history entry. Tests never submit to real postings.
- **Manual:** one live dry run per site before each release, filling and checking without submitting.
- CI builds and tests the Worker, rules and extension.
