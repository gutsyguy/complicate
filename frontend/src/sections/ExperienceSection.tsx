import type { User } from 'firebase/auth'
import { type FormEvent, useState } from 'react'
import type { AppServices } from '../firebase'
import {
  deleteExperience,
  EMPLOYMENT_TYPES,
  type Experience,
  type ExperienceInput,
  experiencesPath,
  type FieldErrors,
  isKeyOf,
  MAX_DESCRIPTION_LENGTH,
  MAX_SHORT_TEXT_LENGTH,
  newDocumentId,
  saveExperience,
  validateExperience,
} from '../profile'
import { useCollection } from '../useFirestore'
import { byStartDateDescending, formatMonth } from '../format'
import { ErrorText, Field, Loaded, SectionHeader } from '../ui'
import { useAction } from '../useAction'
import { type Editing, EntryList, FormActions } from './EntryList'

const EMPTY_EXPERIENCE: ExperienceInput = {
  title: '',
  company: '',
  location: '',
  employmentType: 'full_time',
  startDate: '',
  endDate: '',
  current: false,
  description: '',
}

/** Current roles first, then newest first. */
function compareExperiences(a: Experience, b: Experience): number {
  if (a.current !== b.current) return a.current ? -1 : 1
  return byStartDateDescending(a, b)
}

function ExperienceForm({
  services,
  user,
  editing,
  existing,
  close,
}: {
  services: AppServices
  user: User
  editing: Exclude<Editing, { mode: 'none' }>
  existing: Experience | undefined
  close: () => void
}) {
  const [values, setValues] = useState<ExperienceInput>(() =>
    existing ? { ...existing, endDate: existing.endDate ?? '' } : EMPTY_EXPERIENCE,
  )
  const [errors, setErrors] = useState<FieldErrors<ExperienceInput>>({})
  const save = useAction()
  const field = (name: keyof ExperienceInput) => `experience-${editing.id}-${name}`

  function update<K extends keyof ExperienceInput>(name: K, value: ExperienceInput[K]) {
    setValues((current) => ({ ...current, [name]: value }))
    setErrors((current) => ({ ...current, [name]: undefined }))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    const result = validateExperience(values)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    if (await save.run(() => saveExperience(services, user.uid, editing.id, editing.mode === 'new', result.value))) close()
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4" aria-label="Experience">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={field('title')} label="Position / role" error={errors.title}>
          <input id={field('title')} className="input" maxLength={MAX_SHORT_TEXT_LENGTH} value={values.title}
            onChange={(e) => update('title', e.target.value)} />
        </Field>
        <Field id={field('company')} label="Company" error={errors.company}>
          <input id={field('company')} className="input" maxLength={MAX_SHORT_TEXT_LENGTH} value={values.company}
            onChange={(e) => update('company', e.target.value)} />
        </Field>
        <Field id={field('location')} label="Location" error={errors.location} hint="e.g. Seattle, WA or Remote">
          <input id={field('location')} className="input" maxLength={MAX_SHORT_TEXT_LENGTH} value={values.location}
            onChange={(e) => update('location', e.target.value)} />
        </Field>
        <Field id={field('employmentType')} label="Experience type" error={errors.employmentType}>
          <select id={field('employmentType')} className="input" value={values.employmentType}
            onChange={(e) => isKeyOf(EMPLOYMENT_TYPES, e.target.value) && update('employmentType', e.target.value)}>
            {Object.entries(EMPLOYMENT_TYPES).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </Field>
        <Field id={field('startDate')} label="Start date" error={errors.startDate}>
          <input id={field('startDate')} className="input" type="month" placeholder="YYYY-MM" value={values.startDate}
            onChange={(e) => update('startDate', e.target.value)} />
        </Field>
        <Field id={field('endDate')} label="End date" error={errors.endDate}>
          <input id={field('endDate')} className="input" type="month" placeholder="YYYY-MM" disabled={values.current}
            value={values.current ? '' : (values.endDate ?? '')} onChange={(e) => update('endDate', e.target.value)} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={values.current} onChange={(e) => {
          update('current', e.target.checked)
          if (e.target.checked) update('endDate', '')
        }} />
        I currently work here
      </label>
      <Field id={field('description')} label="Description" error={errors.description}>
        <textarea id={field('description')} className="input min-h-32" maxLength={MAX_DESCRIPTION_LENGTH}
          value={values.description} onChange={(e) => update('description', e.target.value)} />
      </Field>
      <FormActions pending={save.pending} onCancel={close} />
      <ErrorText message={save.error} />
    </form>
  )
}

function ExperienceSummary({ item }: { item: Experience }) {
  const dates = `${formatMonth(item.startDate)} – ${item.endDate ? formatMonth(item.endDate) : 'Present'}`
  return (
    <>
      <h3 className="font-semibold">{item.title}</h3>
      <p className="text-sm">
        {item.company} · {EMPLOYMENT_TYPES[item.employmentType]}
        {item.location && ` · ${item.location}`}
      </p>
      <p className="text-sm text-slate-500">{dates}</p>
      {item.description && <p className="mt-2 whitespace-pre-line text-sm">{item.description}</p>}
    </>
  )
}

export function ExperienceSection({ services, user }: { services: AppServices; user: User }) {
  const path = experiencesPath(user.uid)
  const experiences = useCollection<Experience>(services, path)
  return (
    <section>
      <SectionHeader title="Work experience" description="Roles, internships and contracts, newest first." />
      <Loaded state={experiences}>
        {(items) => (
          <EntryList
            items={[...items].sort(compareExperiences)}
            emptyText="No experience added yet."
            addLabel="Add experience"
            newId={() => newDocumentId(services, path)}
            renderSummary={(item) => <ExperienceSummary item={item} />}
            renderForm={(editing, existing, close) => (
              <ExperienceForm services={services} user={user} editing={editing} existing={existing} close={close} />
            )}
            onDelete={(item) => deleteExperience(services, user.uid, item.id)}
          />
        )}
      </Loaded>
    </section>
  )
}
