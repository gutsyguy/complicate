import type { User } from 'firebase/auth'
import { type FormEvent, useState } from 'react'
import type { AppServices } from '../firebase'
import { isKeyOf, profilePath, type Profile, saveSelfId, SELF_ID_QUESTIONS, type SelfId, type SelfIdQuestion } from '../profile'
import { useDocument } from '../useFirestore'
import { ErrorText, Field, Loaded, SectionHeader } from '../ui'
import { useAction } from '../useAction'

const QUESTION_LABELS: Record<SelfIdQuestion, string> = {
  gender: 'Gender',
  ethnicity: 'Race / ethnicity',
  veteran: 'Veteran status',
  disability: 'Disability status',
}
const QUESTIONS = Object.keys(SELF_ID_QUESTIONS) as SelfIdQuestion[]
/** An unanswered question is saved as missing, which the extension fills as "decline". */
const UNANSWERED = ''

function SelfIdForm({ services, user, saved }: { services: AppServices; user: User; saved: SelfId }) {
  const [values, setValues] = useState<SelfId>(saved)
  const [justSaved, setJustSaved] = useState(false)
  const save = useAction()

  function update(question: SelfIdQuestion, value: string) {
    setJustSaved(false)
    setValues((current) => {
      const next = { ...current }
      if (value === UNANSWERED || !isKeyOf(SELF_ID_QUESTIONS[question], value)) delete next[question]
      else Object.assign(next, { [question]: value })
      return next
    })
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (await save.run(() => saveSelfId(services, user.uid, values))) setJustSaved(true)
  }

  return (
    <form onSubmit={onSubmit} noValidate className="card space-y-4" aria-label="Self-identification">
      <div className="grid gap-4 sm:grid-cols-2">
        {QUESTIONS.map((question) => (
          <Field key={question} id={`self-id-${question}`} label={QUESTION_LABELS[question]}>
            <select id={`self-id-${question}`} className="input" value={values[question] ?? UNANSWERED}
              onChange={(e) => update(question, e.target.value)}>
              <option value={UNANSWERED}>Decline to answer (default)</option>
              {Object.entries(SELF_ID_QUESTIONS[question])
                .filter(([value]) => value !== 'decline')
                .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </Field>
        ))}
      </div>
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

export function SelfIdSection({ services, user }: { services: AppServices; user: User }) {
  const profile = useDocument<Profile>(services, profilePath(user.uid))
  return (
    <section>
      <SectionHeader
        title="Self-identification"
        description="Optional, voluntary questions. Anything left as the default is answered with the form's “decline to answer” option."
      />
      <Loaded state={profile}>{(data) => <SelfIdForm services={services} user={user} saved={data?.selfId ?? {}} />}</Loaded>
    </section>
  )
}
