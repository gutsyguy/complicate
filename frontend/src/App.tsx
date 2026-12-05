import { appConfig, type AppServices } from './firebase'
import { UploadPanel } from './UploadPanel'
import { useAuth } from './useAuth'

function AuthGate({ services }: { services: AppServices }) {
  const { state, signingIn, error, signIn, signOut } = useAuth(services)

  if (state.status === 'loading') return <p>Loading…</p>

  return (
    <>
      {state.status === 'signedOut' ? (
        <button type="button" onClick={signIn} disabled={signingIn}>
          {signingIn ? 'Signing in…' : 'Sign in with Google'}
        </button>
      ) : (
        <>
          <p>
            Signed in as {state.user.email}{' '}
            <button type="button" onClick={signOut}>
              Sign out
            </button>
          </p>
          <UploadPanel services={services} onSessionExpired={signOut} />
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}

function App() {
  return (
    <main>
      <h1>Complicate</h1>
      {appConfig.ok ? <AuthGate services={appConfig.services} /> : <p role="alert">{appConfig.error}</p>}
    </main>
  )
}

export default App
