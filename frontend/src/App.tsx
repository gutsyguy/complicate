import type { User } from 'firebase/auth'
import { useEffect, useState } from 'react'
import { appConfig, type AppServices } from './firebase'
import { ApplicationsSection } from './sections/ApplicationsSection'
import { EducationSection } from './sections/EducationSection'
import { EligibilitySection } from './sections/EligibilitySection'
import { ExperienceSection } from './sections/ExperienceSection'
import { PersonalSection } from './sections/PersonalSection'
import { PreferencesSection } from './sections/PreferencesSection'
import { ResumesSection } from './sections/ResumesSection'
import { SelfIdSection } from './sections/SelfIdSection'
import { SkillsSection } from './sections/SkillsSection'
import { useAuth } from './useAuth'

const TABS = [
  { id: 'personal', label: 'Personal' },
  { id: 'resumes', label: 'Resumes' },
  { id: 'experience', label: 'Experience' },
  { id: 'education', label: 'Education' },
  { id: 'skills', label: 'Skills' },
  { id: 'eligibility', label: 'Eligibility' },
  { id: 'self-id', label: 'Self-ID' },
  { id: 'preferences', label: 'Preferences' },
  { id: 'applications', label: 'Applications' },
] as const
type TabId = (typeof TABS)[number]['id']
const DEFAULT_TAB: TabId = 'personal'

function tabFromHash(): TabId {
  const hash = window.location.hash.slice(1)
  return TABS.find((tab) => tab.id === hash)?.id ?? DEFAULT_TAB
}

/** The selected tab lives in the URL hash, so a reload or the back button keeps it. */
function useHashTab(): TabId {
  const [tab, setTab] = useState<TabId>(tabFromHash)
  useEffect(() => {
    const onHashChange = () => setTab(tabFromHash())
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
  return tab
}

function Workspace({ services, user, onSessionExpired }: { services: AppServices; user: User; onSessionExpired: () => void }) {
  const tab = useHashTab()
  return (
    <>
      <nav aria-label="Sections" className="mb-6 flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800">
        {TABS.map(({ id, label }) => (
          <a
            key={id}
            href={`#${id}`}
            aria-current={tab === id ? 'page' : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap ${
              tab === id
                ? 'border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300'
                : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            {label}
          </a>
        ))}
      </nav>
      {tab === 'personal' && <PersonalSection services={services} user={user} />}
      {tab === 'resumes' && <ResumesSection services={services} user={user} onSessionExpired={onSessionExpired} />}
      {tab === 'experience' && <ExperienceSection services={services} user={user} />}
      {tab === 'education' && <EducationSection services={services} user={user} />}
      {tab === 'skills' && <SkillsSection services={services} user={user} />}
      {tab === 'eligibility' && <EligibilitySection services={services} user={user} />}
      {tab === 'self-id' && <SelfIdSection services={services} user={user} />}
      {tab === 'preferences' && <PreferencesSection services={services} user={user} />}
      {tab === 'applications' && <ApplicationsSection services={services} user={user} onSessionExpired={onSessionExpired} />}
    </>
  )
}

function AuthGate({ services }: { services: AppServices }) {
  const { state, signingIn, error, signIn, signOut } = useAuth(services)

  if (state.status === 'loading') return <p className="text-sm text-slate-500">Loading…</p>

  return (
    <>
      {state.status === 'signedOut' ? (
        <div className="card space-y-3 text-center">
          <p>Sign in to manage your profile and resumes.</p>
          <button type="button" className="btn btn-primary" onClick={signIn} disabled={signingIn}>
            {signingIn ? 'Signing in…' : 'Sign in with Google'}
          </button>
        </div>
      ) : (
        <>
          <p className="mb-4 flex items-center justify-end gap-2 text-sm text-slate-500">
            Signed in as {state.user.email}
            <button type="button" className="btn" onClick={signOut}>
              Sign out
            </button>
          </p>
          {/* Keyed by user: switching accounts remounts every listener and form. */}
          <Workspace key={state.user.uid} services={services} user={state.user} onSessionExpired={signOut} />
        </>
      )}
      {error && (
        <p role="alert" className="alert mt-3">
          {error}
        </p>
      )}
    </>
  )
}

function App() {
  return (
    <main className="mx-auto max-w-4xl px-4 py-10">
      <h1 className="mb-6 text-2xl font-bold tracking-tight">Complicate</h1>
      {appConfig.ok ? (
        <AuthGate services={appConfig.services} />
      ) : (
        <p role="alert" className="alert">
          {appConfig.error}
        </p>
      )}
    </main>
  )
}

export default App
