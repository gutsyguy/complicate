import { describe, expect, it } from 'vitest'
import { answerCategory, type FieldInfo, type Match, type MatchContext, matchField } from './matcher'

const context: MatchContext = {
  data: {
    personal: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', city: 'San Francisco', region: 'California', country: 'USA' },
    preferences: { pronouns: 'She/Her' },
    selfId: { gender: 'female' },
    eligibility: {
      US: { authorized: 'yes', sponsorship: 'no', relocate: '' },
      CA: { authorized: 'no', sponsorship: 'yes', relocate: 'yes' },
    },
    currentJob: { company: 'Acme', title: 'Engineer' },
    latestSchool: 'State University',
  },
  jobCountry: 'US',
}

const YES_NO = ['Yes', 'No']
const withSelfId = (selfId: MatchContext['data']['selfId']): MatchContext => ({ ...context, data: { ...context.data, selfId } })
const field = (label: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  key: crypto.randomUUID(),
  label,
  kind: 'text',
  options: [],
  multiple: false,
  ...overrides,
})
const choice = (label: string, options = YES_NO) => field(label, { kind: 'choice', options })
const option = (text: string): Match => ({ type: 'option', option: text })
const text = (value: string): Match => ({ type: 'text', value })
const left = expect.objectContaining({ type: 'none' })

describe('matchField', () => {
  it.each<[string, FieldInfo, MatchContext, unknown]>([
    // System fields and dictionary labels.
    ['full name system field', field('Full Name', { system: 'fullName' }), context, text('Ada Lovelace')],
    ['email label, any case and required marker', field('Email Address *'), context, text('ada@example.com')],
    ['unknown free text', field('Why do you want to work here?', { kind: 'textarea' }), context, left],
    ['no saved value', field('GitHub'), context, left],
    ['current company', field('Current Company'), context, text('Acme')],
    ['pronouns pick their exact option', choice('What pronouns would you like our team to use when addressing you?', ['He/Him', 'She/Her', 'They/Them']), context, option('She/Her')],
    ['multi-select is never answered', field('Pronouns', { kind: 'choice', options: ['She/Her'], multiple: true }), context, left],
    // Location: the country alias is written the way the form lists it.
    ['location combobox', field('Location', { system: 'location', kind: 'combobox' }), context,
      { type: 'location', query: 'San Francisco', want: 'San Francisco, California, United States', city: 'San Francisco', countryCode: 'US' }],
    ['resume', field('Resume', { system: 'resume', kind: 'file' }), context, { type: 'resume' }],

    // Legal questions: the country comes from the label, or from the job when the label names none.
    ['authorized, US named', choice('Are you legally authorized to work in the United States?'), context, option('Yes')],
    ['authorized, alias and diacritics', choice('Are you authorized to work in the U.S.A.?'), context, option('Yes')],
    ['authorized, other saved country', choice('Are you legally authorized to work in Canada?'), context, option('No')],
    ['sponsorship polarity: yes means needs sponsorship', choice('Will you now or in the future require visa sponsorship to work in Canada?'), context, option('Yes')],
    ['sponsorship naming the company uses the job country', choice('Will you now or in the future require Notion to sponsor an immigration case in order to employ you?'), context, option('No')],
    ['job country unclear', choice('Will you now or in the future require Notion to sponsor an immigration case in order to employ you?'), { ...context, jobCountry: null }, left],
    ['country not saved', choice('Are you legally authorized to work in Germany?'), context, left],
    ['ambiguous country name (also a US state)', choice('Are you legally authorized to work in Georgia?'), { ...context, data: { ...context.data, eligibility: { GE: { authorized: 'yes', sponsorship: 'no', relocate: '' } } } }, left],
    ['two countries named', choice('Are you legally authorized to work in the US or Canada?'), context, left],
    ['negated wording', choice('Are you NOT legally authorized to work in the United States?'), context, left],
    ['negation inside a placeholder', choice('Will you now or in the future require us not to sponsor an immigration case in order to employ you?'), context, left],
    ['unusual options', choice('Are you legally authorized to work in the United States?', ['Yes, I am', 'No, I am not']), context, left],
    ['relocate not stated', choice('Are you willing to relocate?'), context, left],
    ['relocate to a named country', choice('Are you willing to relocate to Canada?'), context, option('Yes')],
    ['legal answer into free text is refused', field('Are you legally authorized to work in the United States?'), context, left],

    // Self-identification: stored answers, and "decline" when missing.
    ['gender stored', choice('Gender', ['Male', 'Female', 'Decline to self-identify']), context, option('Female')],
    ['race missing means decline', field('Race', { system: 'ethnicity', kind: 'choice', options: ['Hispanic or Latino', 'White (Not Hispanic or Latino)', 'Decline to self-identify'] }), context, option('Decline to self-identify')],
    ['veteran decline wording', choice('Veteran Status', ['I identify as one or more of the classifications of protected veteran listed above', 'I am not a protected veteran', 'I decline to self-identify for protected veteran status']), context, option('I decline to self-identify for protected veteran status')],
    ['no decline option on the form', choice('Disability status', ['Yes', 'No']), context, left],

    // Dropdowns whose options load when opened: the adapter picks from the wanted wordings.
    ['gender dropdown', field('Gender', { kind: 'dropdown' }), context, { type: 'choose', wanted: ['female', 'woman'] }],
    ['legal dropdown', field('Are you legally authorized to work in the United States?', { kind: 'dropdown' }), context, { type: 'choose', wanted: ['yes'] }],
    ['text answer into a dropdown', field('School', { kind: 'dropdown' }), context, { type: 'choose', wanted: ['State University'] }],
    // The separate Hispanic/Latino question: answered only from the stored ethnicity, never guessed from race.
    ['hispanic, stored', field('Are you Hispanic/Latino?', { system: 'hispanic', kind: 'dropdown' }), withSelfId({ ethnicity: 'hispanic_latino' }), { type: 'choose', wanted: ['yes'] }],
    ['hispanic, race stored', field('Are you Hispanic/Latino?', { system: 'hispanic', kind: 'dropdown' }), withSelfId({ ethnicity: 'white' }), left],
    ['hispanic, nothing stored', choice('Are you Hispanic/Latino?', ['Yes', 'No', 'Decline To Self Identify']), context, option('Decline To Self Identify')],
  ])('%s', (_name, input, ctx, expected) => {
    expect(matchField(input, ctx)).toEqual(expected)
  })
})

describe('answerCategory', () => {
  it.each<[string, FieldInfo, string]>([
    ['site email field', field('Email', { system: 'email' }), 'known'],
    ['site EEO field, whatever its label', field('Question 4033064', { system: 'gender', kind: 'dropdown' }), 'sensitive'],
    ['hispanic question', field('Are you Hispanic/Latino?', { kind: 'dropdown' }), 'sensitive'],
    ['unknown question', field('Why do you want to work here?'), 'unknown'],
  ])('%s', (_name, input, expected) => {
    expect(answerCategory(input)).toBe(expected)
  })
})
