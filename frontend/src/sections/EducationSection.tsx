import type { User } from 'firebase/auth'
import { type FormEvent, useState } from 'react'
import type { AppServices } from '../firebase'
import {
  DEGREES,
  deleteEducation,
  type Education,
  type EducationDraft,
  educationPath,
  type FieldErrors,
  isKeyOf,
  MAX_GPA,
  MAX_SHORT_TEXT_LENGTH,
  newDocumentId,
  saveEducation,
  validateEducation,
} from '../profile'
import { useCollection } from '../useFirestore'
import { byStartDateDescending, formatMonth } from '../format'
import { ErrorText, Field, Loaded, SectionHeader } from '../ui'
import { useAction } from '../useAction'
import { type Editing, EntryList, FormActions } from './EntryList'

const EMPTY_EDUCATION: EducationDraft = {
  school: '',
  major: '',
  degree: 'bachelor',
  gpa: '',
  startDate: '',
  endDate: '',
}

function EducationForm({
  services,
  user,
  editing,
  existing,
  close,
}: {
  services: AppServices
  user: User
  editing: Exclude<Editing, { mode: 'none' }>
  existing: Education | undefined
  close: () => void
}) {
  const [values, setValues] = useState<EducationDraft>(() =>
    existing ? { ...existing, gpa: existing.gpa === null ? '' : String(existing.gpa) } : EMPTY_EDUCATION,
  )
  const [errors, setErrors] = useState<FieldErrors<EducationDraft>>({})
  const save = useAction()
  const field = (name: keyof EducationDraft) => `education-${editing.id}-${name}`

  function update<K extends keyof EducationDraft>(name: K, value: EducationDraft[K]) {
    setValues((current) => ({ ...current, [name]: value }))
    setErrors((current) => ({ ...current, [name]: undefined }))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    const result = validateEducation(values)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    if (await save.run(() => saveEducation(services, user.uid, editing.id, editing.mode === 'new', result.value))) close()
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4" aria-label="Education">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={field('school')} label="School" error={errors.school}>
          <input id={field('school')} className="input" maxLength={MAX_SHORT_TEXT_LENGTH} value={values.school}
            onChange={(e) => update('school', e.target.value)} />
        </Field>
        <Field id={field('major')} label="Major" error={errors.major}>
          <input id={field('major')} className="input" maxLength={MAX_SHORT_TEXT_LENGTH} value={values.major}
            onChange={(e) => update('major', e.target.value)} />
        </Field>
        <Field id={field('degree')} label="Degree type" error={errors.degree}>
          <select id={field('degree')} className="input" value={values.degree}
            onChange={(e) => isKeyOf(DEGREES, e.target.value) && update('degree', e.target.value)}>
            {Object.entries(DEGREES).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </Field>
        <Field id={field('gpa')} label="GPA" error={errors.gpa} hint={`Optional, 0–${MAX_GPA}`}>
          <input id={field('gpa')} className="input" inputMode="decimal" value={values.gpa}
            onChange={(e) => update('gpa', e.target.value)} />
        </Field>
        <Field id={field('startDate')} label="Start date" error={errors.startDate}>
          <input id={field('startDate')} className="input" type="month" placeholder="YYYY-MM" value={values.startDate}
            onChange={(e) => update('startDate', e.target.value)} />
        </Field>
        <Field id={field('endDate')} label="End date" error={errors.endDate} hint="Use the expected date if still studying">
          <input id={field('endDate')} className="input" type="month" placeholder="YYYY-MM" value={values.endDate}
            onChange={(e) => update('endDate', e.target.value)} />
        </Field>
      </div>
      <FormActions pending={save.pending} onCancel={close} />
      <ErrorText message={save.error} />
    </form>
  )
}

function EducationSummary({ item }: { item: Education }) {
  return (
    <>
      <h3 className="font-semibold">{item.school}</h3>
      <p className="text-sm">
        {DEGREES[item.degree]}, {item.major}
        {item.gpa !== null && ` · GPA ${item.gpa}`}
      </p>
      <p className="text-sm text-slate-500">
        {formatMonth(item.startDate)} – {formatMonth(item.endDate)}
      </p>
    </>
  )
}

export function EducationSection({ services, user }: { services: AppServices; user: User }) {
  const path = educationPath(user.uid)
  const education = useCollection<Education>(services, path)
  return (
    <section>
      <SectionHeader title="Education" description="Schools, degrees and programs, newest first." />
      <Loaded state={education}>
        {(items) => (
          <EntryList
            items={[...items].sort(byStartDateDescending)}
            emptyText="No education added yet."
            addLabel="Add education"
            newId={() => newDocumentId(services, path)}
            renderSummary={(item) => <EducationSummary item={item} />}
            renderForm={(editing, existing, close) => (
              <EducationForm services={services} user={user} editing={editing} existing={existing} close={close} />
            )}
            onDelete={(item) => deleteEducation(services, user.uid, item.id)}
          />
        )}
      </Loaded>
    </section>
  )
}
