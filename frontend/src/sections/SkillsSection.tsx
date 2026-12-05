import type { User } from 'firebase/auth'
import { type FormEvent, type KeyboardEvent, useState } from 'react'
import type { AppServices } from '../firebase'
import { addSkill, MAX_SKILL_LENGTH, MAX_SKILLS, normalizeSkill, type Profile, profilePath, removeSkill } from '../profile'
import { useDocument } from '../useFirestore'
import { ErrorText, Loaded, SectionHeader } from '../ui'
import { useAction } from '../useAction'

function SkillsEditor({ services, user, skills }: { services: AppServices; user: User; skills: string[] }) {
  const [draft, setDraft] = useState('')
  const [inputError, setInputError] = useState<string | null>(null)
  const action = useAction()

  async function add(event?: FormEvent) {
    event?.preventDefault()
    const result = normalizeSkill(draft, skills)
    if ('error' in result) {
      setInputError(result.error)
      return
    }
    setInputError(null)
    // Clear now, not after the server confirms: the chip already shows from Firestore's local cache, and a
    // late clear would wipe whatever the user typed next. On failure, restore it unless they typed something new.
    setDraft('')
    const added = await action.run(() => addSkill(services, user.uid, result.skill))
    if (!added) setDraft((current) => (current === '' ? result.skill : current))
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // A comma also adds, so a pasted "Go, Rust" can be entered one skill at a time. Enter is handled here too:
    // the browser ignores Enter in a form whose submit button is disabled, as Add is while a save is pending.
    if (event.key === ',' || event.key === 'Enter') {
      event.preventDefault()
      void add()
    }
  }

  return (
    <div className="card space-y-4">
      <form onSubmit={add} className="flex gap-2">
        <label htmlFor="skill-input" className="sr-only">
          New skill
        </label>
        <input
          id="skill-input"
          className="input"
          placeholder="e.g. TypeScript, Kubernetes"
          maxLength={MAX_SKILL_LENGTH}
          value={draft}
          aria-invalid={inputError ? true : undefined}
          onChange={(event) => {
            setDraft(event.target.value)
            setInputError(null)
          }}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className="btn btn-primary" disabled={action.pending}>
          Add
        </button>
      </form>
      <ErrorText message={inputError ?? action.error} />
      {skills.length === 0 ? (
        <p className="text-sm text-slate-500">No skills yet. Type one and press Enter.</p>
      ) : (
        <ul className="flex flex-wrap gap-2" aria-label="Skills">
          {skills.map((skill) => (
            <li key={skill} className="chip">
              {skill}
              <button
                type="button"
                className="ml-1 rounded-full px-1 hover:bg-indigo-200 dark:hover:bg-indigo-800"
                aria-label={`Remove ${skill}`}
                disabled={action.pending}
                onClick={() => void action.run(() => removeSkill(services, user.uid, skill))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-slate-500">
        {skills.length} / {MAX_SKILLS}
      </p>
    </div>
  )
}

export function SkillsSection({ services, user }: { services: AppServices; user: User }) {
  const profile = useDocument<Profile>(services, profilePath(user.uid))
  return (
    <section>
      <SectionHeader title="Skills" description="Everything you can list on an application." />
      <Loaded state={profile}>{(data) => <SkillsEditor services={services} user={user} skills={data?.skills ?? []} />}</Loaded>
    </section>
  )
}
