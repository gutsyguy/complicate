// Seeds the Firestore emulator over REST as the "owner" (rules bypassed), with the documents the options
// page would write. Shapes mirror frontend/src/profileModel.ts and firebase/firestore.rules.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect } from '@playwright/test'

const DOCUMENTS_URL = 'http://localhost:8080/v1/projects/demo-complicate/databases/(default)/documents'
export const RESUME_BYTES = readFileSync(new URL('./fixtures/resume.pdf', import.meta.url))
export const RESUME_SHA256 = createHash('sha256').update(RESUME_BYTES).digest('hex')

type Value = string | number | boolean | null | Date | Value[] | { [key: string]: Value }

function encode(value: Value): unknown {
  if (value === null) return { nullValue: null }
  if (value instanceof Date) return { timestampValue: value.toISOString() }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
  return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)])) } }
}

export async function setDocument(path: string, data: Record<string, Value>) {
  const response = await fetch(`${DOCUMENTS_URL}/${path}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encode(v)])) }),
  })
  if (!response.ok) throw new Error(`Seeding ${path} failed: ${response.status} ${await response.text()}`)
}

export const FULL_PROFILE = {
  personal: {
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    phone: '+1 415 555 0100',
    city: 'San Francisco',
    region: 'California',
    country: 'United States',
    linkedinUrl: 'https://www.linkedin.com/in/ada',
  },
  preferences: { pronouns: 'She/Her' },
  selfId: { gender: 'female' },
}

export interface SeedOptions {
  profile?: Record<string, Value>
  eligibility?: Record<string, { authorized: string; sponsorship: string; relocate: string }>
  /** The resume version's file id prefix (see e2e/worker-stub.ts); null seeds a variant with no version. */
  resumeFilePrefix?: string | null
  resumeSha256?: string
}

/** Writes a complete profile with one resume variant ("Backend") as the default. Returns the variant id. */
export async function seedUser(uid: string, options: SeedOptions = {}): Promise<string> {
  const variantId = 'backend'
  const createdAt = new Date('2026-01-01T00:00:00Z')
  await setDocument(`users/${uid}`, { ...FULL_PROFILE, ...options.profile, defaultResumeId: variantId })
  for (const [code, entry] of Object.entries(options.eligibility ?? { US: { authorized: 'yes', sponsorship: 'no', relocate: '' } })) {
    await setDocument(`users/${uid}/eligibility/${code}`, entry)
  }
  await setDocument(`users/${uid}/resumes/${variantId}`, { name: 'Backend', archived: false, createdAt })
  if (options.resumeFilePrefix !== null) {
    const versionId = randomUUID()
    await setDocument(`users/${uid}/resumes/${variantId}/versions/${versionId}`, {
      fileId: `${options.resumeFilePrefix ?? ''}${versionId}.pdf`,
      filename: 'ada-resume.pdf',
      sha256: options.resumeSha256 ?? RESUME_SHA256,
      size: RESUME_BYTES.length,
      uploadedAt: createdAt,
      archived: false,
    })
  }
  return variantId
}

// ---- Reading back what the extension wrote (application history) ----

export type Decoded = string | number | boolean | null | Decoded[] | { [key: string]: Decoded }

interface RestValue {
  nullValue?: null
  stringValue?: string
  booleanValue?: boolean
  integerValue?: string
  doubleValue?: number
  timestampValue?: string
  arrayValue?: { values?: RestValue[] }
  mapValue?: { fields?: Record<string, RestValue> }
}

function decode(value: RestValue): Decoded {
  if (value.stringValue !== undefined) return value.stringValue
  if (value.booleanValue !== undefined) return value.booleanValue
  if (value.integerValue !== undefined) return Number(value.integerValue)
  if (value.doubleValue !== undefined) return value.doubleValue
  if (value.timestampValue !== undefined) return value.timestampValue
  if (value.arrayValue) return (value.arrayValue.values ?? []).map(decode)
  if (value.mapValue) return decodeFields(value.mapValue.fields ?? {})
  return null
}

const decodeFields = (fields: Record<string, RestValue>) =>
  Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)])) as Record<string, Decoded>

/** Every document in a collection, by id (empty when there are none). */
export async function listDocuments(path: string): Promise<Record<string, Record<string, Decoded>>> {
  const response = await fetch(`${DOCUMENTS_URL}/${path}`, { headers: { Authorization: 'Bearer owner' } })
  if (!response.ok) throw new Error(`Listing ${path} failed: ${response.status}`)
  const body = (await response.json()) as { documents?: { name: string; fields?: Record<string, RestValue> }[] }
  return Object.fromEntries((body.documents ?? []).map((d) => [d.name.split('/').pop() ?? '', decodeFields(d.fields ?? {})]))
}

/** The single attempt recorded for `applicationId`, once one exists and matches `check`. */
export async function recordedAttempt(uid: string, applicationId: string, check: (attempt: Record<string, Decoded>) => boolean) {
  let attempt: Record<string, Decoded> | undefined
  await expect
    .poll(async () => {
      const attempts = Object.values(await listDocuments(`users/${uid}/applications/${applicationId}/attempts`))
      attempt = attempts.length === 1 && check(attempts[0]) ? attempts[0] : undefined
      return attempt !== undefined
    }, { timeout: 15_000 })
    .toBe(true)
  return attempt!
}
