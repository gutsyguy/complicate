import type { User } from 'firebase/auth'
import { type FormEvent, useState } from 'react'
import type { AppServices } from '../firebase'
import {
  COUNTRY_CODE_PATTERN,
  deleteEligibility,
  type Eligibility,
  type EligibilityInput,
  eligibilityPath,
  isKeyOf,
  saveEligibility,
  YES_NO,
} from '../profile'
import { useCollection } from '../useFirestore'
import { ErrorText, Field, Loaded, SectionHeader } from '../ui'
import { useAction } from '../useAction'
import { type Editing, EntryList, FormActions } from './EntryList'

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const countryNames = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' })

/** Every two-letter code the browser can name, sorted by English name. */
const COUNTRIES: { code: string; name: string }[] = [...LETTERS]
  .flatMap((first) => [...LETTERS].map((second) => first + second))
  .flatMap((code) => {
    const name = countryNames.of(code)
    return name ? [{ code, name }] : []
  })
  .sort((a, b) => a.name.localeCompare(b.name))

const countryName = (code: string) => countryNames.of(code) ?? code

const EMPTY_ELIGIBILITY: EligibilityInput = { authorized: 'yes', sponsorship: 'no', relocate: '' }
const RELOCATE_OPTIONS = { '': 'Not stated', ...YES_NO } as const

function EligibilityForm({
  services,
  user,
  editing,
  existing,
  takenCodes,
  close,
}: {
  services: AppServices
  user: User
  editing: Exclude<Editing, { mode: 'none' }>
  existing: Eligibility | undefined
  takenCodes: ReadonlySet<string>
  close: () => void
}) {
  const [country, setCountry] = useState(existing?.id ?? '')
  const [values, setValues] = useState<EligibilityInput>(() =>
    existing ? { authorized: existing.authorized, sponsorship: existing.sponsorship, relocate: existing.relocate } : EMPTY_ELIGIBILITY,
  )
  const [countryError, setCountryError] = useState<string>()
  const save = useAction()
  const field = (name: string) => `eligibility-${editing.id || 'new'}-${name}`

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!COUNTRY_CODE_PATTERN.test(country)) return setCountryError('Choose a country.')
    if (editing.mode === 'new' && takenCodes.has(country)) {
      return setCountryError(`${countryName(country)} is already listed; edit it instead.`)
    }
    if (await save.run(() => saveEligibility(services, user.uid, country, values))) close()
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4" aria-label="Eligibility">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={field('country')} label="Country" error={countryError}>
          <select id={field('country')} className="input" value={country} disabled={editing.mode === 'edit'}
            onChange={(e) => { setCountry(e.target.value); setCountryError(undefined) }}>
            <option value="">Choose…</option>
            {COUNTRIES.map(({ code, name }) => (
              <option key={code} value={code}>{name}</option>
            ))}
          </select>
        </Field>
        <Field id={field('authorized')} label="Legally authorized to work there">
          <select id={field('authorized')} className="input" value={values.authorized}
            onChange={(e) => isKeyOf(YES_NO, e.target.value) && setValues({ ...values, authorized: e.target.value })}>
            {Object.entries(YES_NO).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <Field id={field('sponsorship')} label="Needs visa sponsorship now or in the future">
          <select id={field('sponsorship')} className="input" value={values.sponsorship}
            onChange={(e) => isKeyOf(YES_NO, e.target.value) && setValues({ ...values, sponsorship: e.target.value })}>
            {Object.entries(YES_NO).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <Field id={field('relocate')} label="Willing to relocate there">
          <select id={field('relocate')} className="input" value={values.relocate}
            onChange={(e) => isKeyOf(RELOCATE_OPTIONS, e.target.value) && setValues({ ...values, relocate: e.target.value })}>
            {Object.entries(RELOCATE_OPTIONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
      </div>
      <FormActions pending={save.pending} onCancel={close} />
      <ErrorText message={save.error} />
    </form>
  )
}

function EligibilitySummary({ item }: { item: Eligibility }) {
  return (
    <>
      <h3 className="font-semibold">{countryName(item.id)}</h3>
      <p className="text-sm">
        Authorized: {YES_NO[item.authorized]} · Needs sponsorship: {YES_NO[item.sponsorship]}
        {item.relocate !== '' && ` · Relocate: ${YES_NO[item.relocate]}`}
      </p>
    </>
  )
}

export function EligibilitySection({ services, user }: { services: AppServices; user: User }) {
  const eligibility = useCollection<Eligibility>(services, eligibilityPath(user.uid))
  return (
    <section>
      <SectionHeader
        title="Work eligibility"
        description="Answers to work authorization questions, per country. Questions about a country not listed here are left for you to answer."
      />
      <Loaded state={eligibility}>
        {(items) => (
          <EntryList
            items={[...items].sort((a, b) => countryName(a.id).localeCompare(countryName(b.id)))}
            emptyText="No countries added yet."
            addLabel="Add country"
            // The document id is the country chosen in the form.
            newId={() => ''}
            renderSummary={(item) => <EligibilitySummary item={item} />}
            renderForm={(editing, existing, close) => (
              <EligibilityForm services={services} user={user} editing={editing} existing={existing}
                takenCodes={new Set(items.map((item) => item.id))} close={close} />
            )}
            onDelete={(item) => deleteEligibility(services, user.uid, item.id)}
          />
        )}
      </Loaded>
    </section>
  )
}
