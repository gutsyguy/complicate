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
  type Timestamp,
  updateDoc,
} from 'firebase/firestore'
import type { PreparedUpload } from './api'
import { SaveTimeoutError } from './errors'
import type { AppServices } from './firebase'

// ---- Limits (mirrored in firebase/firestore.rules) ----

export const MAX_NAME_LENGTH = 60
export const MAX_EMAIL_LENGTH = 254
export const MAX_PHONE_LENGTH = 30
export const MAX_SHORT_TEXT_LENGTH = 100
export const MAX_URL_LENGTH = 300
export const MAX_DESCRIPTION_LENGTH = 5000
export const MAX_SKILLS = 100
export const MAX_SKILL_LENGTH = 50
export const MAX_VARIANT_NAME_LENGTH = 60
export const MAX_FILENAME_LENGTH = 200
export const MAX_GPA = 10

/** Firestore writes never settle while offline, so the UI stops waiting after this long. */
const SAVE_TIMEOUT_MS = 10_000

const GPA_DECIMAL_FACTOR = 100 // GPA is stored with at most two decimals
const FILE_EXTENSION_PATTERN = /\.[a-z]+$/

const MONTH_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HTTPS_URL_PATTERN = /^https:\/\/\S+$/

// ---- Types ----

export const EMPLOYMENT_TYPES = {
  full_time: 'Full-time',
  part_time: 'Part-time',
  internship: 'Internship',
  contract: 'Contract',
  freelance: 'Freelance',
  self_employed: 'Self-employed',
} as const
export type EmploymentType = keyof typeof EMPLOYMENT_TYPES

export const DEGREES = {
  high_school: 'High school',
  associate: "Associate's",
  bachelor: "Bachelor's",
  master: "Master's",
  doctorate: 'Doctorate',
  bootcamp: 'Bootcamp',
  certificate: 'Certificate',
  other: 'Other',
} as const
export type Degree = keyof typeof DEGREES

export const PERSONAL_FIELDS = [
  'firstName',
  'lastName',
  'preferredName',
  'email',
  'phone',
  'city',
  'region',
  'country',
  'linkedinUrl',
  'githubUrl',
  'websiteUrl',
] as const
export type PersonalField = (typeof PERSONAL_FIELDS)[number]
/** Every field is a string; empty means unset. */
export type PersonalInfo = Record<PersonalField, string>

export interface Profile {
  personal?: Partial<PersonalInfo>
  skills?: string[]
  defaultResumeId?: string | null
}

export interface ExperienceInput {
  title: string
  company: string
  location: string
  employmentType: EmploymentType
  startDate: string
  /** null exactly when `current` is true. */
  endDate: string | null
  current: boolean
  description: string
}
export interface Experience extends ExperienceInput {
  id: string
  createdAt: Timestamp | null
}

export interface EducationInput {
  school: string
  major: string
  degree: Degree
  gpa: number | null
  startDate: string
  /** A future month means expected graduation. */
  endDate: string
}
export interface Education extends EducationInput {
  id: string
  createdAt: Timestamp | null
}

export interface ResumeVariant {
  id: string
  name: string
  archived: boolean
  createdAt: Timestamp | null
}

export interface ResumeVersion {
  /** The uuid part of `fileId`. */
  id: string
  fileId: string
  filename: string
  sha256: string
  size: number
  uploadedAt: Timestamp | null
  archived: boolean
}

// ---- Validation (pure; the forms show these messages next to each field) ----

export type FieldErrors<T> = Partial<Record<keyof T, string>>
export type Validated<T, F> = { ok: true; value: T } | { ok: false; errors: FieldErrors<F> }

const REQUIRED_MESSAGE = 'Required.'
const tooLongMessage = (maxLength: number) => `At most ${maxLength} characters.`
const END_BEFORE_START_MESSAGE = 'End date must be on or after the start date.'

/** True when the value is one of the object's keys; narrows select values to their enum. */
export function isKeyOf<T extends object>(object: T, key: PropertyKey): key is keyof T {
  return Object.hasOwn(object, key)
}

function requiredText(value: string, maxLength: number): string | undefined {
  if (value.trim() === '') return REQUIRED_MESSAGE
  if (value.length > maxLength) return tooLongMessage(maxLength)
  return undefined
}

function optionalText(value: string, maxLength: number): string | undefined {
  return value.length > maxLength ? tooLongMessage(maxLength) : undefined
}

/** Adds the end-before-start error when both months are otherwise valid. */
function checkDateRange(errors: { startDate?: string; endDate?: string }, startDate: string, endDate: string | null) {
  if (!errors.startDate && !errors.endDate && endDate !== null && endDate < startDate) {
    errors.endDate = END_BEFORE_START_MESSAGE
  }
}

function monthError(value: string): string | undefined {
  if (value === '') return REQUIRED_MESSAGE
  return MONTH_PATTERN.test(value) ? undefined : 'Use the format YYYY-MM.'
}

function withoutEmpty<T>(errors: FieldErrors<T>): FieldErrors<T> {
  return Object.fromEntries(Object.entries(errors).filter(([, message]) => message !== undefined)) as FieldErrors<T>
}

export function validateExperience(input: ExperienceInput): Validated<ExperienceInput, ExperienceInput> {
  // Built key by key: the form may hold a stored entry's id and createdAt, which the rules refuse in a write.
  const value: ExperienceInput = {
    employmentType: input.employmentType,
    startDate: input.startDate,
    current: input.current,
    title: input.title.trim(),
    company: input.company.trim(),
    location: input.location.trim(),
    description: input.description.trim(),
    endDate: input.current ? null : input.endDate,
  }
  const errors: FieldErrors<ExperienceInput> = withoutEmpty({
    title: requiredText(value.title, MAX_SHORT_TEXT_LENGTH),
    company: requiredText(value.company, MAX_SHORT_TEXT_LENGTH),
    location: optionalText(value.location, MAX_SHORT_TEXT_LENGTH),
    employmentType: isKeyOf(EMPLOYMENT_TYPES, value.employmentType) ? undefined : 'Choose a type.',
    description: optionalText(value.description, MAX_DESCRIPTION_LENGTH),
    startDate: monthError(value.startDate),
    endDate: value.endDate === null ? undefined : monthError(value.endDate),
  })
  checkDateRange(errors, value.startDate, value.endDate)
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value }
}

/** The education form keeps GPA as typed text until it is validated. */
export type EducationDraft = Omit<EducationInput, 'gpa'> & { gpa: string }

/** Empty means no GPA; a comma is accepted as the decimal separator. */
function parseGpa(text: string): { gpa: number | null } | { error: string } {
  const trimmed = text.trim().replace(',', '.')
  if (trimmed === '') return { gpa: null }
  const gpa = Number(trimmed)
  if (!Number.isFinite(gpa) || gpa < 0 || gpa > MAX_GPA) return { error: `Enter a number from 0 to ${MAX_GPA}.` }
  return { gpa: Math.round(gpa * GPA_DECIMAL_FACTOR) / GPA_DECIMAL_FACTOR }
}

export function validateEducation(form: EducationDraft): Validated<EducationInput, EducationDraft> {
  const parsedGpa = parseGpa(form.gpa)
  const errors: FieldErrors<EducationDraft> = withoutEmpty({
    school: requiredText(form.school, MAX_SHORT_TEXT_LENGTH),
    major: requiredText(form.major, MAX_SHORT_TEXT_LENGTH),
    degree: isKeyOf(DEGREES, form.degree) ? undefined : 'Choose a degree.',
    gpa: 'error' in parsedGpa ? parsedGpa.error : undefined,
    startDate: monthError(form.startDate),
    endDate: monthError(form.endDate),
  })
  checkDateRange(errors, form.startDate, form.endDate)
  if (Object.keys(errors).length > 0 || 'error' in parsedGpa) return { ok: false, errors }
  return {
    ok: true,
    // Built key by key: the form may hold a stored entry's id and createdAt, which the rules refuse in a write.
    value: {
      school: form.school.trim(),
      major: form.major.trim(),
      degree: form.degree,
      gpa: parsedGpa.gpa,
      startDate: form.startDate,
      endDate: form.endDate,
    },
  }
}

const PERSONAL_MAX_LENGTHS: Record<PersonalField, number> = {
  firstName: MAX_NAME_LENGTH,
  lastName: MAX_NAME_LENGTH,
  preferredName: MAX_NAME_LENGTH,
  email: MAX_EMAIL_LENGTH,
  phone: MAX_PHONE_LENGTH,
  city: MAX_SHORT_TEXT_LENGTH,
  region: MAX_SHORT_TEXT_LENGTH,
  country: MAX_SHORT_TEXT_LENGTH,
  linkedinUrl: MAX_URL_LENGTH,
  githubUrl: MAX_URL_LENGTH,
  websiteUrl: MAX_URL_LENGTH,
}
const URL_FIELDS: ReadonlySet<PersonalField> = new Set(['linkedinUrl', 'githubUrl', 'websiteUrl'])

export function validatePersonal(form: PersonalInfo): Validated<PersonalInfo, PersonalInfo> {
  const value = Object.fromEntries(PERSONAL_FIELDS.map((field) => [field, form[field].trim()])) as PersonalInfo
  const errors: FieldErrors<PersonalInfo> = {}
  for (const field of PERSONAL_FIELDS) {
    const text = value[field]
    if (text.length > PERSONAL_MAX_LENGTHS[field]) {
      errors[field] = tooLongMessage(PERSONAL_MAX_LENGTHS[field])
    } else if (text !== '' && URL_FIELDS.has(field) && !HTTPS_URL_PATTERN.test(text)) {
      errors[field] = 'Enter a full link starting with https://'
    }
  }
  if (value.email !== '' && !errors.email && !EMAIL_PATTERN.test(value.email)) errors.email = 'Enter a valid email.'
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value }
}

export const EMPTY_PERSONAL: PersonalInfo = Object.fromEntries(PERSONAL_FIELDS.map((field) => [field, ''])) as PersonalInfo

/** Trims and collapses whitespace; returns an error message instead when the skill can't be stored. */
export function normalizeSkill(raw: string, existing: readonly string[]): { skill: string } | { error: string } {
  const skill = raw.trim().replace(/\s+/g, ' ')
  if (skill === '') return { error: 'Type a skill first.' }
  if (skill.length > MAX_SKILL_LENGTH) return { error: tooLongMessage(MAX_SKILL_LENGTH) }
  if (existing.some((other) => other.toLowerCase() === skill.toLowerCase())) return { error: `${skill} is already listed.` }
  if (existing.length >= MAX_SKILLS) return { error: `At most ${MAX_SKILLS} skills.` }
  return { skill }
}

// ---- Firestore paths ----

export const profilePath = (uid: string) => `users/${uid}`
export const experiencesPath = (uid: string) => `users/${uid}/experiences`
export const educationPath = (uid: string) => `users/${uid}/education`
export const resumesPath = (uid: string) => `users/${uid}/resumes`
export const versionsPath = (uid: string, variantId: string) => `users/${uid}/resumes/${variantId}/versions`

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
