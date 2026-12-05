import { collection, doc, getDoc, getDocs } from 'firebase/firestore/lite'
import {
  educationPath,
  type EducationInput,
  eligibilityPath,
  type EligibilityInput,
  experiencesPath,
  type ExperienceInput,
  profilePath,
  type Profile,
  resumesPath,
  versionsPath,
} from '../../../frontend/src/profileModel'
import type { FillPayload, ResumeResult, VariantOption } from '../shared/messages'
import { workerGet } from './auth'
import { UserFacingError } from './errors'
import { getServices } from './services'

const HTTP_OK = 200
const BASE64_CHUNK_BYTES = 0x8000
const CONTENT_TYPES_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

interface StoredVariant {
  name: string
  archived: boolean
}
interface StoredVersion {
  fileId: string
  filename: string
  sha256: string
  archived: boolean
  uploadedAt: { toMillis(): number } | null
}

// ---- Profile ----

export async function readProfile(uid: string): Promise<Profile> {
  const snapshot = await getDoc(doc(getServices().db, profilePath(uid)))
  return (snapshot.data() as Profile | undefined) ?? {}
}

/**
 * Reads everything a fill needs. Any profile read failing rejects (the fill is aborted and the page left
 * untouched), so a failed read is never mistaken for a missing answer. The resume fails on its own.
 */
export async function loadFillData(uid: string, variantId: string | null): Promise<FillPayload> {
  const { db } = getServices()
  const [profile, experiences, education, eligibility, resume] = await Promise.all([
    readProfile(uid),
    getDocs(collection(db, experiencesPath(uid))),
    getDocs(collection(db, educationPath(uid))),
    getDocs(collection(db, eligibilityPath(uid))),
    loadResume(uid, variantId),
  ])
  const currentJobs = experiences.docs.map((d) => d.data() as ExperienceInput).filter((job) => job.current)
  // Only an unambiguous current job is used: with two current jobs, "current company" is left for the user.
  const currentJob = currentJobs.length === 1 ? { company: currentJobs[0].company, title: currentJobs[0].title } : null
  const schools = education.docs.map((d) => d.data() as EducationInput).sort((a, b) => (b.endDate ?? '').localeCompare(a.endDate ?? ''))
  return {
    personal: profile.personal ?? {},
    preferences: profile.preferences ?? {},
    selfId: profile.selfId ?? {},
    eligibility: Object.fromEntries(eligibility.docs.map((d) => [d.id, d.data() as EligibilityInput])),
    currentJob,
    latestSchool: schools[0]?.school ?? null,
    resume,
  }
}

// ---- Resumes ----

async function newestVersion(uid: string, variantId: string): Promise<StoredVersion | null> {
  // Filtered and sorted here rather than in a query, which would need a composite index.
  const versions = await getDocs(collection(getServices().db, versionsPath(uid, variantId)))
  const usable = versions.docs.map((d) => d.data() as StoredVersion).filter((version) => !version.archived)
  usable.sort((a, b) => (b.uploadedAt?.toMillis() ?? 0) - (a.uploadedAt?.toMillis() ?? 0))
  return usable[0] ?? null
}

/** Non-archived variants, each marked usable when it has a version to send. One read per variant (a handful). */
export async function listVariants(uid: string): Promise<VariantOption[]> {
  const variants = await getDocs(collection(getServices().db, resumesPath(uid)))
  const active = variants.docs.filter((d) => !(d.data() as StoredVariant).archived)
  return Promise.all(
    active.map(async (d) => ({
      id: d.id,
      name: (d.data() as StoredVariant).name,
      usable: (await newestVersion(uid, d.id)) !== null,
    })),
  )
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes)
  let binary = ''
  for (let offset = 0; offset < view.length; offset += BASE64_CHUNK_BYTES) {
    binary += String.fromCharCode(...view.subarray(offset, offset + BASE64_CHUNK_BYTES))
  }
  return btoa(binary)
}

function contentTypeFor(fileId: string): string {
  const extension = fileId.split('.').pop() ?? ''
  return CONTENT_TYPES_BY_EXTENSION[extension] ?? 'application/octet-stream'
}

/**
 * Downloads the variant's newest version and checks it against the hash recorded at upload. Never throws:
 * any failure becomes a reason shown on the resume field, and mismatched bytes are never attached.
 */
export async function loadResume(uid: string, variantId: string | null): Promise<ResumeResult> {
  if (variantId === null) return { ok: false, variantId, reason: 'No resume chosen. Add one in your profile.' }
  try {
    const version = await newestVersion(uid, variantId)
    if (!version) return { ok: false, variantId, reason: 'This resume has no version to send.' }
    const response = await workerGet(`/v1/files/${encodeURIComponent(version.fileId)}`)
    if (response.status !== HTTP_OK) return { ok: false, variantId, reason: 'The resume could not be downloaded.' }
    const bytes = await response.arrayBuffer()
    if ((await sha256Hex(bytes)) !== version.sha256) {
      return { ok: false, variantId, reason: 'The downloaded resume did not match the stored file, so it was not attached.' }
    }
    return { ok: true, variantId, filename: version.filename, contentType: contentTypeFor(version.fileId), base64: toBase64(bytes) }
  } catch (err) {
    // Signed out or offline say so; anything else stays generic.
    return { ok: false, variantId, reason: err instanceof UserFacingError ? err.message : 'The resume could not be downloaded.' }
  }
}
