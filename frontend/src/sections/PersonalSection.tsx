import type { User } from 'firebase/auth'
import { type FormEvent, useState } from 'react'
import type { AppServices } from '../firebase'
import {
  EMPTY_PERSONAL,
  PERSONAL_FIELDS,
  type FieldErrors,
  type PersonalField,
  type PersonalInfo,
  profilePath,
  type Profile,
  savePersonal,
  validatePersonal,
} from '../profile'
import { useDocument } from '../useFirestore'
import { ErrorText, Field, Loaded, SectionHeader } from '../ui'
import { useAction } from '../useAction'

interface FieldSpec {
  field: PersonalField
  label: string
  type?: 'email' | 'tel' | 'url'
  autoComplete: string
  placeholder?: string
}

const FIELD_GROUPS: { title: string; fields: FieldSpec[] }[] = [
  {
    title: 'Name',
    fields: [
      { field: 'firstName', label: 'First name', autoComplete: 'given-name' },
      { field: 'lastName', label: 'Last name', autoComplete: 'family-name' },
      { field: 'preferredName', label: 'Preferred name', autoComplete: 'nickname' },
    ],
  },
  {
    title: 'Contact',
    fields: [
      { field: 'email', label: 'Email', type: 'email', autoComplete: 'email' },
      { field: 'phone', label: 'Phone', type: 'tel', autoComplete: 'tel' },
    ],
  },
  {
    title: 'Location',
    fields: [
      { field: 'city', label: 'City', autoComplete: 'address-level2' },
      { field: 'region', label: 'State / region', autoComplete: 'address-level1' },
      { field: 'country', label: 'Country', autoComplete: 'country-name' },
    ],
  },
  {
    title: 'Links',
    fields: [
      { field: 'linkedinUrl', label: 'LinkedIn', type: 'url', autoComplete: 'url', placeholder: 'https://www.linkedin.com/in/…' },
      { field: 'githubUrl', label: 'GitHub', type: 'url', autoComplete: 'url', placeholder: 'https://github.com/…' },
      { field: 'websiteUrl', label: 'Website / portfolio', type: 'url', autoComplete: 'url', placeholder: 'https://…' },
    ],
  },
]

/** The saved values, or on first visit a suggestion from the Google account (not saved until the user clicks Save). */
function initialValues(saved: Profile['personal'] | undefined, user: User): PersonalInfo {
  if (saved) return { ...EMPTY_PERSONAL, ...saved }
  const [firstName = '', ...rest] = (user.displayName ?? '').split(' ')
  return { ...EMPTY_PERSONAL, firstName, lastName: rest.join(' '), email: user.email ?? '' }
}

function PersonalForm({ services, user, saved }: { services: AppServices; user: User; saved: Profile['personal'] }) {
  const [values, setValues] = useState<PersonalInfo>(() => initialValues(saved, user))
  const [baseline, setBaseline] = useState<PersonalInfo>(() => ({ ...EMPTY_PERSONAL, ...saved }))
  const [errors, setErrors] = useState<FieldErrors<PersonalInfo>>({})
  const [justSaved, setJustSaved] = useState(false)
  const save = useAction()
  const dirty = PERSONAL_FIELDS.some((field) => values[field] !== baseline[field])

  function update(field: PersonalField, value: string) {
    setValues((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
    setJustSaved(false)
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    const result = validatePersonal(values)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    if (await save.run(() => savePersonal(services, user.uid, result.value))) {
      setValues(result.value)
      setBaseline(result.value)
      setJustSaved(true)
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-6">
      {FIELD_GROUPS.map((group) => (
        <fieldset key={group.title} className="card">
          <legend className="px-1 text-sm font-semibold">{group.title}</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            {group.fields.map(({ field, label, type, autoComplete, placeholder }) => (
              <Field key={field} id={`personal-${field}`} label={label} error={errors[field]}>
                <input
                  id={`personal-${field}`}
                  className="input"
                  type={type ?? 'text'}
                  autoComplete={autoComplete}
                  placeholder={placeholder}
                  value={values[field]}
                  aria-invalid={errors[field] ? true : undefined}
                  onChange={(event) => update(field, event.target.value)}
                />
              </Field>
            ))}
          </div>
        </fieldset>
      ))}
      <div className="flex items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={save.pending || !dirty}>
          {save.pending ? 'Saving…' : 'Save'}
        </button>
        <p role="status" className="text-sm text-slate-500">
          {justSaved && !dirty && 'Saved.'}
          {!saved && !justSaved && 'Pre-filled from your Google account. Review it and click Save.'}
        </p>
      </div>
      <ErrorText message={save.error} />
    </form>
  )
}

export function PersonalSection({ services, user }: { services: AppServices; user: User }) {
  const profile = useDocument<Profile>(services, profilePath(user.uid))
  return (
    <section>
      <SectionHeader title="Personal info" description="Used to fill the contact fields of job applications." />
      <Loaded state={profile}>
        {(data) => <PersonalForm services={services} user={user} saved={data?.personal} />}
      </Loaded>
    </section>
  )
}
