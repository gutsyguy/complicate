import { FirebaseError } from 'firebase/app'
import type { AppServices } from './firebase'

// Mirrors the Worker's limits and checks (worker/src/files.ts) so bad files fail before uploading.
export const MAX_FILE_MB = 10
const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024
const PDF_MARKER_SEARCH_BYTES = 1024
const PDF_MARKER = [0x25, 0x50, 0x44, 0x46, 0x2d] // "%PDF-"
const ZIP_LOCAL_FILE_HEADER = [0x50, 0x4b, 0x03, 0x04] // DOCX is a zip container
const CONTENT_SHA256_HEADER = 'X-Content-SHA256'
// Matches the Worker's RETRY_AFTER_SECONDS, used if the header is missing or unreadable.
const DEFAULT_RETRY_AFTER_SECONDS = 5
const FILES_PATH = '/v1/files/'
const HTTP_INSUFFICIENT_STORAGE = 507
// The Worker's per-user quota (worker/src/files.ts MAX_FILES_PER_USER / MAX_BYTES_PER_USER).
const STORAGE_FULL_MESSAGE =
  'Storage limit reached (50 files / 100 MB). Archived files still count until account cleanup.'

/** An error whose message is written for the user to read. */
export class UserFacingError extends Error {}

/** The user must sign in (again): no user, a rejected token, or a token that can't be refreshed. */
export class NotSignedInError extends UserFacingError {
  name = 'NotSignedInError'
  constructor() {
    super('Your session has ended. Please sign in again.')
  }
}

/** The Worker or the network could not be reached. */
export class NetworkError extends UserFacingError {
  name = 'NetworkError'
  constructor(cause: unknown) {
    super('Could not reach the server. Check your connection and try again.', { cause })
  }
}

/** The Worker is temporarily unable to authenticate requests. */
export class RetryLaterError extends UserFacingError {
  name = 'RetryLaterError'
  readonly retryAfterSeconds: number
  constructor(retryAfterSeconds: number) {
    super(`The server is temporarily unavailable. Try again in ${retryAfterSeconds} seconds.`)
    this.retryAfterSeconds = retryAfterSeconds
  }
}

/** The Worker refused the request; its message is written to be shown to users. */
export class RequestFailedError extends UserFacingError {
  name = 'RequestFailedError'
}

/** A file that the Worker would refuse, caught before uploading. */
export class InvalidFileError extends UserFacingError {
  name = 'InvalidFileError'
}

function startsWith(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
  return prefix.every((byte, index) => bytes[offset + index] === byte)
}

/** Detects PDF or DOCX from the bytes, the same way the Worker does; the filename is not trusted. */
function detectResumeType(bytes: Uint8Array): ResumeFileType | null {
  if (startsWith(bytes, ZIP_LOCAL_FILE_HEADER)) return 'docx'
  const searchEnd = Math.min(bytes.length, PDF_MARKER_SEARCH_BYTES) - PDF_MARKER.length
  for (let offset = 0; offset <= searchEnd; offset++) {
    if (startsWith(bytes, PDF_MARKER, offset)) return 'pdf'
  }
  return null
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export type ResumeFileType = 'pdf' | 'docx'

export interface PreparedUpload {
  /** Generated once per chosen file, so retrying the upload can never create a duplicate. */
  id: string
  type: ResumeFileType
  sha256: string
  bytes: Uint8Array<ArrayBuffer>
}

/** Validates a chosen file and fixes its upload id and hash. */
export async function prepareUpload(file: File): Promise<PreparedUpload> {
  if (file.size === 0) throw new InvalidFileError('The file is empty.')
  if (file.size > MAX_FILE_BYTES) throw new InvalidFileError(`The file is larger than ${MAX_FILE_MB} MB.`)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const type = detectResumeType(bytes)
  if (!type) throw new InvalidFileError('Only PDF and DOCX files are accepted.')
  return { id: `${crypto.randomUUID()}.${type}`, type, sha256: await sha256Hex(bytes), bytes }
}

async function idToken(services: AppServices): Promise<string> {
  const user = services.auth.currentUser
  if (!user) throw new NotSignedInError()
  try {
    // Firebase refreshes an expired token here, so a later 401 means the token is truly rejected.
    return await user.getIdToken()
  } catch (err) {
    if (err instanceof FirebaseError && err.code === 'auth/network-request-failed') {
      throw new NetworkError(err)
    }
    throw new NotSignedInError()
  }
}

function parseRetryAfter(header: string | null): number {
  const seconds = Number(header)
  return Number.isInteger(seconds) && seconds > 0 ? seconds : DEFAULT_RETRY_AFTER_SECONDS
}

async function workerErrorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json()
    if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') {
      return body.error
    }
  } catch {
    // Not JSON (e.g. a proxy error page); fall through to the generic message.
  }
  return `Request failed (${response.status}).`
}

/** Calls the Worker as the signed-in user. Every failure becomes one of the errors above. */
async function workerFetch(services: AppServices, path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${await idToken(services)}`)

  let response: Response
  try {
    response = await fetch(new URL(path, services.workerUrl), { ...init, headers })
  } catch (err) {
    throw new NetworkError(err)
  }

  if (response.ok) return response
  if (response.status === 401) throw new NotSignedInError()
  if (response.status === 503) throw new RetryLaterError(parseRetryAfter(response.headers.get('Retry-After')))
  if (response.status === HTTP_INSUFFICIENT_STORAGE) throw new RequestFailedError(STORAGE_FULL_MESSAGE)
  throw new RequestFailedError(await workerErrorMessage(response))
}

/** Uploads a prepared file. Safe to retry with the same PreparedUpload: the Worker answers 200 for a repeat. */
export async function uploadResume(services: AppServices, upload: PreparedUpload): Promise<void> {
  await workerFetch(services, FILES_PATH + upload.id, {
    method: 'PUT',
    headers: { [CONTENT_SHA256_HEADER]: upload.sha256 },
    body: upload.bytes,
  })
}

/** Downloads one of the user's PDFs as a Blob typed for inline preview (the Worker sends it as an attachment). */
export async function downloadResume(services: AppServices, fileId: string): Promise<Blob> {
  const response = await workerFetch(services, FILES_PATH + fileId, { method: 'GET' })
  let bytes: ArrayBuffer
  try {
    bytes = await response.arrayBuffer()
  } catch (err) {
    throw new NetworkError(err) // the connection dropped mid-download
  }
  return new Blob([bytes], { type: 'application/pdf' })
}

/** The stored file differs from the one recorded as sent, so showing it would misrepresent the application. */
export class ResumeMismatchError extends UserFacingError {
  name = 'ResumeMismatchError'
  constructor() {
    super('The stored file does not match the resume that was sent, so it is not shown.')
  }
}

/** Downloads the exact resume version an application sent, checked against the hash recorded at Submit. */
export async function fetchVerifiedResume(services: AppServices, fileId: string, sha256: string): Promise<Blob> {
  const blob = await downloadResume(services, fileId)
  if ((await sha256Hex(new Uint8Array(await blob.arrayBuffer()))) !== sha256) throw new ResumeMismatchError()
  return blob
}
