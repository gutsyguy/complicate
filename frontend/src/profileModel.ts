// The profile's shape, limits, validation and Firestore paths. Imports nothing, so the
// extension can share it without pulling in Firebase.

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

const GPA_DECIMAL_FACTOR = 100 // GPA is stored with at most two decimals

const MONTH_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HTTPS_URL_PATTERN = /^https:\/\/\S+$/

// ---- Types ----

/** The parts of a Firestore Timestamp the app uses; structural so this file needs no Firebase import. */
export interface StoredTimestamp {
  toMillis(): number
  toDate(): Date
}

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

// Self-identification (US EEO categories). Every question is optional, and a missing answer means "decline".
export const GENDERS = { female: 'Female', male: 'Male', non_binary: 'Non-binary', decline: 'Decline to answer' } as const
export const ETHNICITIES = {
  hispanic_latino: 'Hispanic or Latino',
  white: 'White',
  black: 'Black or African American',
  asian: 'Asian',
  native_american: 'American Indian or Alaska Native',
  pacific_islander: 'Native Hawaiian or Other Pacific Islander',
  two_or_more: 'Two or more races',
  decline: 'Decline to answer',
} as const
export const VETERAN_STATUSES = {
  protected_veteran: 'I am a protected veteran',
  not_veteran: 'I am not a protected veteran',
  decline: 'Decline to answer',
} as const
export const DISABILITY_STATUSES = {
  yes: 'Yes, I have a disability',
  no: 'No, I do not have a disability',
  decline: 'Decline to answer',
} as const

export const SELF_ID_QUESTIONS = {
  gender: GENDERS,
  ethnicity: ETHNICITIES,
  veteran: VETERAN_STATUSES,
  disability: DISABILITY_STATUSES,
} as const
export type SelfIdQuestion = keyof typeof SELF_ID_QUESTIONS
export type SelfId = { [Q in SelfIdQuestion]?: keyof (typeof SELF_ID_QUESTIONS)[Q] }

export const MAX_PRONOUNS_LENGTH = 30
/** Answers to common non-legal questions. Every field is a string; empty means unset. */
export interface Preferences {
  /** Matched exactly against a form's options, e.g. "She/Her". */
  pronouns: string
}

export interface Profile {
  personal?: Partial<PersonalInfo>
  skills?: string[]
  defaultResumeId?: string | null
  selfId?: SelfId
  preferences?: Partial<Preferences>
}

/** Work eligibility for one country; the document id is its ISO 3166-1 alpha-2 code. */
export const YES_NO = { yes: 'Yes', no: 'No' } as const
export type YesNo = keyof typeof YES_NO
export interface EligibilityInput {
  authorized: YesNo
  sponsorship: YesNo
  /** Empty means not stated. */
  relocate: YesNo | ''
}
export interface Eligibility extends EligibilityInput {
  /** The country code. */
  id: string
}

export const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/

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
  createdAt: StoredTimestamp | null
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
  createdAt: StoredTimestamp | null
}

export interface ResumeVariant {
  id: string
  name: string
  archived: boolean
  createdAt: StoredTimestamp | null
}

export interface ResumeVersion {
  /** The uuid part of `fileId`. */
  id: string
  fileId: string
  filename: string
  sha256: string
  size: number
  uploadedAt: StoredTimestamp | null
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
export const eligibilityPath = (uid: string) => `users/${uid}/eligibility`
export const versionsPath = (uid: string, variantId: string) => `users/${uid}/resumes/${variantId}/versions`
export const applicationsPath = (uid: string) => `users/${uid}/applications`
export const attemptsPath = (uid: string, applicationId: string) => `users/${uid}/applications/${applicationId}/attempts`

// ---- Application history (docs/ROADMAP.md, M5) ----

export const MAX_JOB_DESCRIPTION_LENGTH = 20_000
export const MAX_COMPANY_LENGTH = 200
export const MAX_ROLE_LENGTH = 300
export const MAX_JOB_URL_LENGTH = 500
export const MAX_ANSWERS = 100
export const MAX_ANSWER_LABEL_LENGTH = 500
export const MAX_ANSWER_VALUE_LENGTH = 2000
export const MAX_RESUME_FILENAME_LENGTH = 200
/** Each part of an application id: the company slug and the ATS job id. */
export const JOB_KEY_PART_PATTERN = /^[A-Za-z0-9-]{1,100}$/

export const ATS_IDS = ['ashby', 'greenhouse', 'lever'] as const
export type AtsId = (typeof ATS_IDS)[number]

export const APPLICATION_STATUSES = {
  needs_confirmation: 'Needs confirmation',
  submitted: 'Submitted',
  not_submitted: 'Not submitted',
} as const
export type ApplicationStatus = keyof typeof APPLICATION_STATUSES

/**
 * One question as it stood at Submit. `value` is kept only for questions the extension recognizes as
 * non-sensitive (name, email, links...); every other answer is reduced to its state.
 */
export interface RecordedAnswer {
  label: string
  state: 'answered' | 'unanswered' | 'declined'
  value: string | null
}

/** `verified`: the attached bytes hash to this stored version. `unknown`: some other file was sent. */
export type RecordedResume =
  | { match: 'verified'; variantId: string; versionId: string; fileId: string; filename: string; sha256: string }
  | { match: 'unknown'; filename: string }
  | { match: 'none' }

export interface ApplicationJob {
  ats: AtsId
  companySlug: string
  jobId: string
  company: string
  role: string
  /** https only, or '' when unknown. */
  jobUrl: string
  /** Plain text, never HTML. */
  description: string
}

export interface Application extends ApplicationJob {
  id: string
  latest: { attemptId: string; status: ApplicationStatus; clickedAt: StoredTimestamp | null }
}

export interface ApplicationAttempt {
  id: string
  status: ApplicationStatus
  /** null exactly while the status is needs_confirmation. */
  confirmedBy: 'ats' | 'user' | null
  clickedAt: StoredTimestamp | null
  resume: RecordedResume
  answers: RecordedAnswer[]
}

export const applicationIdOf = (ats: AtsId, companySlug: string, jobId: string) => `${ats}_${companySlug}_${jobId}`
