import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  type DocumentReference,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore'
import type { PreparedUpload } from './api'
import { SaveTimeoutError } from './errors'
import type { AppServices } from './firebase'
import {
  type Application,
  applicationsPath,
  attemptsPath,
  educationPath,
  type EducationInput,
  eligibilityPath,
  type EligibilityInput,
  experiencesPath,
  type ExperienceInput,
  MAX_FILENAME_LENGTH,
  type PersonalInfo,
  type Preferences,
  profilePath,
  type SelfId,
  resumesPath,
  versionsPath,
} from './profileModel'

export * from './profileModel'

/** Firestore writes never settle while offline, so the UI stops waiting after this long. */
const SAVE_TIMEOUT_MS = 10_000
const FILE_EXTENSION_PATTERN = /\.[a-z]+$/

/** Picks a fresh document id without writing, so a retried create reuses it instead of duplicating. */
export function newDocumentId(services: AppServices, path: string): string {
  return doc(collection(services.db, path)).id
}

// ---- Writes ----

/** Waits for the server to acknowledge a write, but not forever: offline writes stay queued. */
async function withTimeout(write: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SaveTimeoutError()), SAVE_TIMEOUT_MS)
  })
  try {
    await Promise.race([write, timeout])
  } finally {
    clearTimeout(timer)
  }
}

const profileRef = (services: AppServices, uid: string) => doc(services.db, profilePath(uid))

/** Creates the document, or updates its fields while keeping `createdAt`. */
function createOrUpdate(ref: DocumentReference, isNew: boolean, fields: object): Promise<void> {
  return isNew ? setDoc(ref, { ...fields, createdAt: serverTimestamp() }) : updateDoc(ref, { ...fields })
}

export function savePersonal(services: AppServices, uid: string, personal: PersonalInfo) {
  return withTimeout(setDoc(profileRef(services, uid), { personal }, { merge: true }))
}

export function savePreferences(services: AppServices, uid: string, preferences: Preferences) {
  return withTimeout(setDoc(profileRef(services, uid), { preferences }, { merge: true }))
}

// arrayUnion / arrayRemove so two open tabs never overwrite each other's skills.
export function addSkill(services: AppServices, uid: string, skill: string) {
  return withTimeout(setDoc(profileRef(services, uid), { skills: arrayUnion(skill) }, { merge: true }))
}

export function removeSkill(services: AppServices, uid: string, skill: string) {
  return withTimeout(setDoc(profileRef(services, uid), { skills: arrayRemove(skill) }, { merge: true }))
}

export function saveExperience(services: AppServices, uid: string, id: string, isNew: boolean, input: ExperienceInput) {
  return withTimeout(createOrUpdate(doc(services.db, experiencesPath(uid), id), isNew, input))
}

export function deleteExperience(services: AppServices, uid: string, id: string) {
  return withTimeout(deleteDoc(doc(services.db, experiencesPath(uid), id)))
}

export function saveEducation(services: AppServices, uid: string, id: string, isNew: boolean, input: EducationInput) {
  return withTimeout(createOrUpdate(doc(services.db, educationPath(uid), id), isNew, input))
}

export function deleteEducation(services: AppServices, uid: string, id: string) {
  return withTimeout(deleteDoc(doc(services.db, educationPath(uid), id)))
}

/** One document per country, so saving one country never races another. */
export function saveEligibility(services: AppServices, uid: string, countryCode: string, input: EligibilityInput) {
  return withTimeout(setDoc(doc(services.db, eligibilityPath(uid), countryCode), { ...input }))
}

export function deleteEligibility(services: AppServices, uid: string, countryCode: string) {
  return withTimeout(deleteDoc(doc(services.db, eligibilityPath(uid), countryCode)))
}

/** Replaces the whole selfId map (mergeFields), so a cleared answer is removed and reads as "decline". */
export function saveSelfId(services: AppServices, uid: string, selfId: SelfId) {
  return withTimeout(setDoc(profileRef(services, uid), { selfId }, { mergeFields: ['selfId'] }))
}

export function createVariant(services: AppServices, uid: string, id: string, name: string) {
  return withTimeout(createOrUpdate(doc(services.db, resumesPath(uid), id), true, { name: name.trim(), archived: false }))
}

export function renameVariant(services: AppServices, uid: string, id: string, name: string) {
  return withTimeout(updateDoc(doc(services.db, resumesPath(uid), id), { name: name.trim() }))
}

export function setVariantArchived(services: AppServices, uid: string, id: string, archived: boolean) {
  return withTimeout(updateDoc(doc(services.db, resumesPath(uid), id), { archived }))
}

/** A default that points at a missing or archived variant is treated as no default by the UI. */
export function setDefaultResume(services: AppServices, uid: string, variantId: string | null) {
  return withTimeout(setDoc(profileRef(services, uid), { defaultResumeId: variantId }, { merge: true }))
}

/** Strips the extension from an upload id: the version document id is the file's uuid. */
export const versionIdOf = (fileId: string) => fileId.replace(FILE_EXTENSION_PATTERN, '')

/**
 * Records an uploaded file as a new version. Versions are immutable, so a retry whose first
 * attempt actually landed must not write again (it would be refused): check first.
 */
export async function addVersion(
  services: AppServices,
  uid: string,
  variantId: string,
  upload: PreparedUpload,
  filename: string,
) {
  const ref = doc(services.db, versionsPath(uid, variantId), versionIdOf(upload.id))
  const existing = await getDoc(ref)
  if (existing.exists()) return
  await withTimeout(
    setDoc(ref, {
      fileId: upload.id,
      filename: filename.slice(0, MAX_FILENAME_LENGTH),
      sha256: upload.sha256,
      size: upload.bytes.byteLength,
      uploadedAt: serverTimestamp(),
      archived: false,
    }),
  )
}

export function setVersionArchived(services: AppServices, uid: string, variantId: string, versionId: string, archived: boolean) {
  return withTimeout(updateDoc(doc(services.db, versionsPath(uid, variantId), versionId), { archived }))
}

/**
 * The user's answer for an attempt Ashby never confirmed. The rules allow it only while the attempt is
 * unresolved, so it can't overwrite a confirmation that arrived meanwhile (the error is shown instead).
 */
export function resolveAttempt(
  services: AppServices,
  uid: string,
  application: Application,
  attemptId: string,
  status: 'submitted' | 'not_submitted',
) {
  const batch = writeBatch(services.db)
  batch.update(doc(services.db, attemptsPath(uid, application.id), attemptId), { status, confirmedBy: 'user' })
  if (application.latest.attemptId === attemptId) {
    batch.update(doc(services.db, applicationsPath(uid), application.id), { 'latest.status': status })
  }
  return withTimeout(batch.commit())
}
