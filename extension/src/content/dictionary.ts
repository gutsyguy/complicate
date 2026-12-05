// Wording seen on Ashby forms, matched exactly after normalizeText. Add entries only from forms observed in
// the wild (docs/ROADMAP.md, M3): a question that isn't here is left empty and highlighted.

/** Text answers from the profile, keyed by what they fill. */
export const TEXT_LABELS = {
  fullName: ['full name', 'name', 'legal name', 'full legal name'],
  firstName: ['first name', 'legal first name', 'given name'],
  lastName: ['last name', 'legal last name', 'family name', 'surname'],
  preferredName: ['preferred name', 'preferred first name'],
  email: ['email', 'email address'],
  phone: ['phone', 'phone number', 'mobile phone', 'mobile phone number', 'cell phone'],
  linkedinUrl: ['linkedin', 'linkedin profile', 'linkedin url', 'linkedin profile url'],
  githubUrl: ['github', 'github profile', 'github url'],
  websiteUrl: ['website', 'personal website', 'portfolio', 'portfolio url', 'website url', 'portfolio website'],
  city: ['city', 'current city'],
  currentCompany: ['current company', 'current employer'],
  currentTitle: ['current title', 'current job title'],
  school: ['school', 'university', 'college'],
  pronouns: ['pronouns', 'what are your pronouns', 'what pronouns would you like our team to use when addressing you'],
} as const
export type TextAnswerKey = keyof typeof TEXT_LABELS

/** Ashby's built-in fields, by the label's `for` id. */
export const SYSTEM_FIELDS: Record<string, TextAnswerKey | 'location' | 'resume' | SelfIdKey> = {
  _systemfield_name: 'fullName',
  _systemfield_email: 'email',
  _systemfield_location: 'location',
  _systemfield_resume: 'resume',
  _systemfield_eeoc_gender: 'gender',
  _systemfield_eeoc_race: 'ethnicity',
  _systemfield_eeoc_veteran_status: 'veteran',
  _systemfield_eeoc_disability_status: 'disability',
}

export const LOCATION_LABELS = ['location', 'current location', 'where are you located']

// ---- Legal questions ----
// Whole-label templates. {country} must name exactly one country; {any} is free text (e.g. the company) that
// may not contain a negation. A template without {country} uses the job's own country, if the page states one.

export type LegalQuestion = 'authorized' | 'sponsorship' | 'relocate'

export const LEGAL_TEMPLATES: Record<LegalQuestion, string[]> = {
  authorized: [
    'are you legally authorized to work in {country}',
    'are you authorized to work in {country}',
    'are you currently authorized to work in {country}',
    'are you legally eligible to work in {country}',
    'are you eligible to work in {country}',
  ],
  sponsorship: [
    'will you now or in the future require {any} to sponsor an immigration case in order to employ you',
    'will you now or in the future require sponsorship for employment visa status',
    'will you now or in the future require visa sponsorship',
    'will you now or in the future require visa sponsorship to work in {country}',
    'will you now or in the future require sponsorship to work in {country}',
    'do you now or will you in the future require visa sponsorship',
  ],
  relocate: ['are you willing to relocate', 'are you open to relocation', 'are you willing to relocate to {country}'],
}

/** Words that would flip a question's meaning if they appear inside a placeholder. */
export const NEGATION_WORDS = /\b(not|no|never|without|dont|doesnt|wont|cannot|cant|neither|nor)\b/

export const YES_OPTIONS = ['yes']
export const NO_OPTIONS = ['no']

// ---- Self-identification ----

export type SelfIdKey = 'gender' | 'ethnicity' | 'veteran' | 'disability'

export const SELF_ID_LABELS: Record<SelfIdKey, string[]> = {
  gender: ['gender', 'gender identity'],
  ethnicity: ['race', 'ethnicity', 'race ethnicity', 'race and ethnicity'],
  veteran: ['veteran status', 'protected veteran status'],
  disability: ['disability status', 'disability'],
}

export const DECLINE_OPTIONS = [
  'decline to self identify',
  'i decline to self identify',
  'decline to answer',
  'i decline to answer',
  'prefer not to say',
  'i prefer not to say',
  'i dont wish to answer',
  'i do not wish to answer',
  'i do not want to answer',
]

/** Option wordings for each stored answer (normalized). Keys mirror SELF_ID_QUESTIONS in profileModel.ts. */
export const SELF_ID_OPTIONS: Record<SelfIdKey, Record<string, string[]>> = {
  gender: {
    female: ['female', 'woman'],
    male: ['male', 'man'],
    non_binary: ['non binary', 'nonbinary'],
    decline: DECLINE_OPTIONS,
  },
  ethnicity: {
    hispanic_latino: ['hispanic or latino'],
    white: ['white', 'white not hispanic or latino'],
    black: ['black or african american', 'black or african american not hispanic or latino'],
    asian: ['asian', 'asian not hispanic or latino'],
    native_american: ['american indian or alaska native', 'american indian or alaska native not hispanic or latino'],
    pacific_islander: [
      'native hawaiian or other pacific islander',
      'native hawaiian or other pacific islander not hispanic or latino',
    ],
    two_or_more: ['two or more races', 'two or more races not hispanic or latino'],
    decline: DECLINE_OPTIONS,
  },
  veteran: {
    protected_veteran: [
      'i identify as one or more of the classifications of protected veteran listed above',
      'i am a protected veteran',
    ],
    not_veteran: ['i am not a protected veteran'],
    decline: [...DECLINE_OPTIONS, 'i decline to self identify for protected veteran status'],
  },
  disability: {
    yes: ['yes i have a disability or have had one in the past', 'yes i have a disability'],
    no: ['no i do not have a disability and have not had one in the past', 'no i do not have a disability'],
    decline: DECLINE_OPTIONS,
  },
}
