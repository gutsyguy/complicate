# Complicate extension

A Chrome (MV3) extension that fills job applications on Ashby, Greenhouse and Lever from the profile you keep in
the options page (`frontend/`, hosted at complicate.pages.dev). It fills only when you click **Fill**, and it never
submits: you review every answer and press Submit yourself.

## How it works

- **Popup** (`src/popup/`): sign in, pick the resume to attach, click Fill, and see what was filled and what needs you.
- **Service worker** (`src/background/`):
  - signs in with the Chrome profile's Google account (`chrome.identity`), then exchanges that for a Firebase session
  - reads your profile from Firestore only when you click Fill
  - downloads the resume from the Worker and checks it against its stored SHA-256
- **Content script** (`src/content/`) runs only on the allow-listed job sites (`src/shared/allowlist.ts`), through
  one adapter per site (`ashby.ts`, `greenhouse.ts`, `lever.ts`, all implementing `adapter.ts`):
  - finds the form's questions
  - matches each one exactly against known wordings (`src/content/dictionary.ts`)
  - fills the empty questions it is sure of, and highlights the rest
  - records your Submit on a form it filled (application history, below)

Rules the code keeps:

- **Never guess.** An unknown, reworded or ambiguous question is left empty and highlighted. Legal questions are
  answered only for a country you saved in Eligibility. That country comes from the question itself, or from the
  job's own location when the question names none.
- **Never overwrite you.** Questions that already have an answer, or that you have typed in, are left alone.
- **Sensitive answers stay in memory.** Eligibility and self-identification are read on Fill, used, and dropped.
  They are never stored by the extension, logged, or shown in the popup.

## Supported sites

| Site | Hosts | Notes |
| --- | --- | --- |
| Ashby | `jobs.ashbyhq.com` | Embedded boards switch jobs with `?ashby_jid=`. |
| Greenhouse | `job-boards.greenhouse.io` (and `boards.greenhouse.io`, which now redirects there) | Company-site iframe embeds (`/embed/job_app?for=&token=`) work too. Dropdowns are react-selects opened like a click; the resume is uploaded by Greenhouse as soon as it is attached. |
| Lever | `jobs.lever.co` | Location is picked from Lever's own suggestions (city and country must match exactly one). Lever reads the resume after it is attached; fields it changes afterwards are flagged. |

Out of scope for now: the EU hosts (`jobs.eu.lever.co`, `job-boards.eu.greenhouse.io`) and Greenhouse's old
server-rendered form, which Greenhouse no longer serves.

## Application history (M5)

When you press Submit on a form Complicate filled, the content script (`src/content/history.ts`) reads the page as
it stands and the service worker (`src/background/history.ts`) records it under
`users/{uid}/applications/{ats_company_jobId}/attempts/{attemptId}`. The options page lists records in its
Applications tab and previews the exact resume sent.

- **What is kept:** the company, role, job URL and description (plain text, at most 20,000 characters), the
  resume variant and version (`verified` only when the attached bytes hash to that version, otherwise
  `unknown`), and each question's label with its final state.
- **Answer values:** kept only for questions the dictionary recognizes as non-sensitive (name, email, phone,
  links, location, school, employer). Eligibility, self-ID and pronouns keep only "answered" or "declined", and
  every unrecognized question keeps only "answered" or "unanswered".
- **Status:** `needs_confirmation` at the click; `submitted` once the site confirms it after that click: Ashby's
  success view replaces the form, while Greenhouse (`/confirmation`) and Lever (`/thanks`) navigate to a
  confirmation page. A confirmation page counts only in the tab that pressed Submit, for the same job, within five
  minutes; a bookmarked or reloaded one confirms nothing. Otherwise the user settles it in the options page. A re-click (after a validation error) updates the
  same attempt; each new fill starts a new one.
- **Durable:** records wait in `chrome.storage.local` (`historyQueue`, at most 50) until Firestore accepts them.
  The queue is synced when a record is added, when the popup opens, on browser start and after sign-in. Records
  Firestore refuses are kept and counted in the popup, never dropped.
- **Known limits:** the history needs a live check on Ashby (without submitting a real application) for the
  success-view selector (`SUCCESS_CONTAINER` in `src/content/ashby.ts`) and for embedded job boards' URLs. If the
  extension is reloaded or updated while a form is open, that page's Submit can't be recorded. A Greenhouse embed
  whose confirmation lands on the company's own page can't be seen, so it stays `needs_confirmation` for you to
  settle. On sites that navigate away at once, the hash-checked resume record may not be sent, leaving it `unknown`.

## Keyword check

On a job page, **Check keywords** in the popup lists the skill and technology keywords the job description
mentions, split into the ones the chosen resume mentions and the ones it doesn't.

- It all runs in the popup, on this device. The job description comes from the page's own job data, and the
  resume is the same hash-checked file a fill attaches (PDF or DOCX). Nothing is stored or sent anywhere new.
- Keywords come from a fixed dictionary (`src/shared/keywordDictionary.ts`) plus the skills in your profile.
  Matching is whole-word and never guesses: words that are also everyday English ("Go", "Make", "rust") only
  count in a form that can't be mistaken (`golang`, `Makefile`, the capitalized product name).
- If the resume can't be read (a scan, a password, an unsupported format), the job's keywords are still listed,
  with the reason.

## Setup

1. `cp .env.example .env.local`, then fill in the values.
2. Generate the extension's key pair. The public key keeps the extension id fixed, which the OAuth client is bound to:
   ```sh
   openssl genrsa 2048 | openssl pkcs8 -topk8 -nocrypt -out key.pem   # private: keep it out of git (*.pem is ignored)
   openssl rsa -in key.pem -pubout -outform DER | openssl base64 -A    # → VITE_EXTENSION_PUBLIC_KEY
   ```
   Load the built extension once to read its id on `chrome://extensions`.
3. In Google Cloud for the Firebase project:
   - Go to APIs & Services → Credentials, create an OAuth client of type **Chrome Extension** with that id, and
     put its client id in `VITE_GOOGLE_OAUTH_CLIENT_ID`.
   - Make sure the Firebase browser API key has no HTTP-referrer restriction that would block `chrome-extension://`.
4. Run `RELEASE_BUILD=1 pnpm build`. A release build refuses to start if any value is missing.
5. Load `dist/` with **Load unpacked** on `chrome://extensions`.

The Worker needs no change: the extension has a host permission for the Worker's URL, so its requests skip CORS.

Sign-in uses the Google account of the Chrome profile. To use another account, use another Chrome profile.

## Development

| Command | What it does |
| --- | --- |
| `pnpm build` | Typecheck and build `dist/`. |
| `pnpm lint` | Lint the extension. |
| `pnpm test` | Run the matcher's table tests (`src/content/matcher.test.ts`). |
| `pnpm check:manifest` | Fail if `dist/` could run outside the allow-list or contains test-only code. |
| `pnpm test:e2e` | Build `dist-e2e/` and run the Playwright tests against the Firebase emulators. |

The e2e tests:

- load the unpacked extension
- replay recorded forms (`e2e/fixtures/ashby-notion.har.zip`, `greenhouse.har.zip`, `lever.har.zip`) and
  hand-written Ashby-like pages
- serve resumes from a local stub (`e2e/worker-stub.ts`)
- block every request that could submit, and fail if one is attempted
- send Greenhouse's resume uploads to the local stub instead of Greenhouse's storage

When a site's markup changes, re-record it with `node scripts/record-ashby.mjs` or
`node scripts/record-ats.mjs greenhouse|lever`. The recorders are read-only: they never fill or submit anything
(they only type a city to record location suggestions), and the saved files have cookies, per-visit tokens and
signed upload policies removed (`scripts/har.mjs`).
