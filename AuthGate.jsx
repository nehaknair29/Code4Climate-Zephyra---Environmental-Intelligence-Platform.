import {
  createContext,
  useContext,
  useEffect,
  useState
} from 'react'

const Session = createContext(null)

const button = {
  padding: '12px 18px',
  background: '#125c47',
  color: 'white',
  borderRadius: 12,
  border: 0,
  cursor: 'pointer',
  fontWeight: 600
}

const input = {
  display: 'block',
  width: '100%',
  boxSizing: 'border-box',
  border: '1px solid #a6c6b9',
  borderRadius: 12,
  padding: 12,
  marginTop: 5,
  background: 'white',
  color: '#133c30'
}

async function api(action, body) {
  const response = await fetch('/api/auth/' + action, {
    method: body ? 'POST' : 'GET',
    credentials: 'same-origin',
    headers: body
      ? { 'Content-Type': 'application/json' }
      : {},
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000)
  })

  if (action === 'me' && response.status === 401) {
    return null
  }

  const data = await response.json().catch(() => null)

  if (!response.ok || !data) {
    throw Error(
      data?.error || 'Check the backend on port 4000.'
    )
  }

  return data
}

// USER PROFILE AND LOGOUT

export function Account() {
  const session = useContext(Session)

  if (!session) return null

  const { user, logout, busy, error } = session

  return (
    <section style={{
      background: '#e3f5eb',
      color: '#123e34',
      padding: 20,
      borderRadius: 16,
      margin: '16px 0'
    }}>
      <h2 style={{ fontSize: 20, fontWeight: 700 }}>
        {user.name}
      </h2>

      <p style={{
        marginBottom: 12,
        overflowWrap: 'anywhere'
      }}>
        {user.email}
      </p>

      <button
        type="button"
        style={button}
        disabled={busy}
        onClick={logout}
      >
        Sign out
      </button>

      {error && <p role="alert">{error}</p>}
    </section>
  )
}

// AUTHENTICATION

export default function AuthGate({ children }) {
  const [user, setUser] = useState(undefined)
  const [signup, setSignup] = useState(false)
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const loading = user === undefined

  useEffect(() => {
    let active = true
    let checking = false

    async function check() {
      if (checking || (document.hidden && !loading)) return

      checking = true

      try {
        const data = await api('me')

        if (active) {
          setUser(data?.user || null)
        }
      } catch {
        if (active) {
          setUser(null)
          setError(
            'Cannot verify session. Check the backend and reload.'
          )
        }
      } finally {
        checking = false
      }
    }

    if (busy) return

    if (loading) check()

    const timer = setInterval(check, 60000)

    window.addEventListener('focus', check)

    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [busy, loading])

  async function submit(event) {
    event.preventDefault()

    if (busy) return

    const body = Object.fromEntries(
      new FormData(event.currentTarget)
    )

    setBusy(true)
    setError('')

    let created = false

    try {
      if (signup) {
        await api('register', body)
        created = true
        setSignup(false)
      }

      await api('login', {
        email: body.email,
        password: body.password
      })

      const data = await api('me')

      if (!data?.user) {
        throw Error('Session cookie missing.')
      }

      setVisible(false)
      setUser(data.user)

    } catch (err) {
      setError(
        (created ? 'Account created. Sign in again. ' : '') +
        err.message
      )
    } finally {
      setBusy(false)
    }
  }

  async function logout() {
    setBusy(true)
    setError('')

    try {
      await api('logout', {})
      setUser(null)
      setSignup(false)
      setVisible(false)
    } catch {
      setError('Sign out failed. Please retry.')
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return <p role="status">Checking session…</p>
  }

  if (user) {
    return (
      <Session.Provider value={{
        user,
        logout,
        busy,
        error
      }}>
        {children}
      </Session.Provider>
    )
  }

  return (
    <main style={{
      minHeight: '100dvh',
      display: 'grid',
      placeItems: 'center',
      background:
        'radial-gradient(circle at top right,#31765d,#0b3029 70%)',
      color: '#143e33',
      padding: 20,
      boxSizing: 'border-box'
    }}>

      <form
        onSubmit={submit}
        style={{
          display: 'grid',
          gap: 16,
          width: 'min(100%,420px)',
          background: '#fbfffc',
          borderRadius: 24,
          padding: 'clamp(22px,5vw,38px)',
          boxSizing: 'border-box',
          boxShadow: '0 20px 60px #001d1733'
        }}
      >

        <strong style={{
          color: '#137455',
          fontSize: 21
        }}>
          Zephyra.
        </strong>

        <h1 style={{
          fontSize: 28,
          fontWeight: 700
        }}>
          {signup ? 'Create your account' : 'Welcome back'}
        </h1>

        {signup && (
          <label>
            Full name
            <input
              style={input}
              name="name"
              autoComplete="name"
              required
              maxLength={100}
            />
          </label>
        )}

        <label>
          Email
          <input
            style={input}
            type="email"
            name="email"
            autoComplete="email"
            required
            maxLength={255}
          />
        </label>

        <label>
          Password
          <input
            style={input}
            type={visible ? 'text' : 'password'}
            name="password"
            autoComplete={
              signup ? 'new-password' : 'current-password'
            }
            required
            minLength={signup ? 12 : 1}
            maxLength={128}
          />
        </label>

        {signup && (
          <small>Use at least 12 characters.</small>
        )}

        <label>
          <input
            type="checkbox"
            checked={visible}
            onChange={event =>
              setVisible(event.target.checked)
            }
          /> Show password
        </label>

        {error && (
          <p role="alert" style={{ color: '#972e21' }}>
            {error}
          </p>
        )}

        <button style={button} disabled={busy}>
          {busy
            ? 'Please wait…'
            : signup
              ? 'Create account'
              : 'Sign in'}
        </button>

        <button
          type="button"
          disabled={busy}
          style={{
            color: '#125c47',
            cursor: 'pointer'
          }}
          onClick={() => {
            setSignup(!signup)
            setError('')
            setVisible(false)
          }}
        >
          {signup
            ? 'Have an account? Sign in'
            : 'New to Zephyra? Sign up'}
        </button>

      </form>
    </main>
  )
}