// Checks a Submit snapshot at the trust boundary (the service worker) before it is queued: right types, capped
// lengths, and no answer value unless the answer is one that may keep it. Firestore rules are the backstop.
import {
  JOB_KEY_PART_PATTERN,
  MAX_ANSWER_LABEL_LENGTH,
  MAX_ANSWER_VALUE_LENGTH,
  MAX_ANSWERS,
  MAX_COMPANY_LENGTH,
  MAX_JOB_DESCRIPTION_LENGTH,
  MAX_RESUME_FILENAME_LENGTH,
  MAX_ROLE_LENGTH,
  type RecordedAnswer,
  type RecordedResume,
} from '../../../frontend/src/profileModel'
import type { SubmitSnapshot } from './messages'

const SHA256_PATTERN = /^[0-9a-f]{64}$/
const PDF_FILE_ID = /^.{1,195}\.pdf$/
const MAX_ID_LENGTH = 128
const ANSWER_STATES: ReadonlySet<string> = new Set(['answered', 'unanswered', 'declined'])

const text = (value: unknown, maxLength: number) => (typeof value === 'string' ? value.slice(0, maxLength) : '')
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH

function sanitizeAnswer(value: unknown): RecordedAnswer | null {
  if (!isRecord(value) || typeof value.state !== 'string' || !ANSWER_STATES.has(value.state)) return null
  const state = value.state as RecordedAnswer['state']
  // Only an answered question can carry a value; declined and unanswered never do.
  const kept = state === 'answered' && typeof value.value === 'string' ? value.value.slice(0, MAX_ANSWER_VALUE_LENGTH) : null
  return { label: text(value.label, MAX_ANSWER_LABEL_LENGTH), state, value: kept }
}

function sanitizeResume(value: unknown): RecordedResume {
  if (!isRecord(value)) return { match: 'none' }
  if (
    value.match === 'verified' &&
    isId(value.variantId) &&
    isId(value.versionId) &&
    typeof value.fileId === 'string' &&
    PDF_FILE_ID.test(value.fileId) &&
    typeof value.sha256 === 'string' &&
    SHA256_PATTERN.test(value.sha256) &&
    typeof value.filename === 'string' &&
    value.filename.length > 0
  ) {
    return {
      match: 'verified',
      variantId: value.variantId,
      versionId: value.versionId,
      fileId: value.fileId,
      filename: value.filename.slice(0, MAX_RESUME_FILENAME_LENGTH),
      sha256: value.sha256,
    }
  }
  // Anything else that names a file is a file Complicate can't vouch for.
  if (value.match === 'verified' || value.match === 'unknown') {
    return { match: 'unknown', filename: text(value.filename, MAX_RESUME_FILENAME_LENGTH) }
  }
  return { match: 'none' }
}

/** A posting id usable as part of an application id, or null. */
export function sanitizeJobIdHint(value: unknown): string | null {
  return typeof value === 'string' && JOB_KEY_PART_PATTERN.test(value) ? value : null
}

export function sanitizeSnapshot(raw: SubmitSnapshot): SubmitSnapshot {
  const answers = Array.isArray(raw.answers) ? raw.answers.slice(0, MAX_ANSWERS).map(sanitizeAnswer) : []
  const clickedAt = typeof raw.clickedAt === 'number' && Number.isFinite(raw.clickedAt) ? raw.clickedAt : Date.now()
  return {
    company: text(raw.company, MAX_COMPANY_LENGTH),
    role: text(raw.role, MAX_ROLE_LENGTH),
    description: text(raw.description, MAX_JOB_DESCRIPTION_LENGTH),
    jobIdHint: sanitizeJobIdHint(raw.jobIdHint),
    clickedAt,
    answers: answers.filter((answer): answer is RecordedAnswer => answer !== null),
    resume: sanitizeResume(raw.resume),
  }
}
