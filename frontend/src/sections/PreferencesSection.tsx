import type { User } from 'firebase/auth'
import { type FormEvent, useState } from 'react'
import type { AppServices } from '../firebase'
import { MAX_PRONOUNS_LENGTH, type Preferences, profilePath, type Profile, savePreferences } from '../profile'
import { useDocument } from '../useFirestore'
import { ErrorText, Field, Loaded, SectionHeader } from '../ui'
import { useAction } from '../useAction'

const EMPTY_PREFERENCES: Preferences = { pronouns: '' }

function PreferencesForm({ services, user, saved }: { services: AppServices; user: User; saved: Profile['preferences'] }) {
  const [values, setValues] = useState<Preferences>({ ...EMPTY_PREFERENCES, ...saved })
  const [justSaved, setJustSaved] = useState(false)
  const save = useAction()

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    const preferences: Preferences = { pronouns: values.pronouns.trim() }
    if (await save.run(() => savePreferences(services, user.uid, preferences))) {
      setValues(preferences)
      setJustSaved(true)
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="card space-y-4" aria-label="Preferences">
      <Field id="preferences-pronouns" label="Pronouns" hint="Filled only when a form offers exactly this option, e.g. She/Her">
        <input id="preferences-pronouns" className="input" maxLength={MAX_PRONOUNS_LENGTH} value={values.pronouns}
          onChange={(e) => { setValues({ ...values, pronouns: e.target.value }); setJustSaved(false) }} />
      </Field>
      <div className="flex items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={save.pending}>
          {save.pending ? 'Saving…' : 'Save'}
        </button>
        <p role="status" className="text-sm text-slate-500">{justSaved && 'Saved.'}</p>
      </div>
      <ErrorText message={save.error} />
    </form>
  )
}

export function PreferencesSection({ services, user }: { services: AppServices; user: User }) {
  const profile = useDocument<Profile>(services, profilePath(user.uid))
  return (
    <section>
      <SectionHeader title="Preferences" description="Answers to common optional questions." />
      <Loaded state={profile}>{(data) => <PreferencesForm services={services} user={user} saved={data?.preferences} />}</Loaded>
    </section>
  )
}
