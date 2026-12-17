import { pool } from './db.mjs'
import {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken
} from './auth.mjs'

const origins = new Set(
  process.env.APP_ORIGIN
    ? [process.env.APP_ORIGIN]
    : [
        'http://localhost:5173',
        'http://127.0.0.1:5173'
      ]
)

const attempts = new Map()

setInterval(() => {
  attempts.clear()
}, 60000).unref()

// Authentication cookie
function cookie(res, token, seconds) {
  const secure = process.env.NODE_ENV === 'production'
    ? '; Secure'
    : ''

  res.setHeader(
    'Set-Cookie',
    `zephyra=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure}`
  )
}

export async function handleAuth(req, res, send) {
  const path = req.url
    .split('?')[0]
    .slice('/api/auth/'.length)

  if (path === 'carbon') {
    const { carbon } = await import('./carbon.mjs')
    return carbon(req, send, origins)
  }

  if (path === 'saved') return (await import('./saved.mjs')).saved(req,send,origins)
  if (!['me', 'register', 'login', 'logout'].includes(path)) {
    return send(404, {
      error: 'Unknown endpoint'
    })
  }

  const method = path === 'me' ? 'GET' : 'POST'

  if (req.method !== method) {
    res.setHeader('Allow', method)

    return send(405, {
      error: 'Use ' + method
    })
  }

  // =====================================
  // GET CURRENT USER
  // =====================================

  if (path === 'me') {
    const token = req.headers.cookie
      ?.match(/(?:^|;\s*)zephyra=([^;]+)/)?.[1]

    let id

    try {
      id = Number(verifyToken(token).sub)
    } catch {
      id = null
    }

    if (!Number.isSafeInteger(id) || id < 1) {
      return send(401, {
        error: 'Please sign in'
      })
    }

    const [[user]] = await pool.execute(
      'SELECT id, name, email FROM users WHERE id = ?',
      [id]
    )

    if (!user) {
      return send(401, {
        error: 'Please sign in'
      })
    }

    return send(200, { user })
  }

  // Validate request origin
  if (!origins.has(req.headers.origin)) {
    return send(403, {
      error: 'Unexpected origin'
    })
  }

  // =====================================
  // LOGOUT
  // =====================================

  if (path === 'logout') {
    cookie(res, '', 0)

    return send(200, {
      ok: true
    })
  }

  // Basic rate limiting
  const ip = req.socket.remoteAddress
  const count = (attempts.get(ip) || 0) + 1

  attempts.set(ip, count)

  if (count > 20) {
    return send(429, {
      error: 'Try again in a minute'
    })
  }

  // Validate content type
  if (!/^application\/json(?:;|$)/i.test(
    req.headers['content-type'] || ''
  )) {
    return send(415, {
      error: 'Send JSON'
    })
  }

  // Read request body
  let raw = ''

  req.setEncoding('utf8')

  for await (const chunk of req) {
    raw += chunk

    if (raw.length > 8192) {
      return send(413, {
        error: 'Request too large'
      })
    }
  }

  let body

  try {
    body = JSON.parse(raw)
  } catch {
    return send(400, {
      error: 'Invalid JSON'
    })
  }

  const name = typeof body?.name === 'string'
    ? body.name.trim()
    : ''

  const email = typeof body?.email === 'string'
    ? body.email.trim().toLowerCase()
    : ''

  const password = body?.password

  // Validate user input
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 255 ||
    typeof password !== 'string' ||
    !password ||
    password.length > 128
  ) {
    return send(400, {
      error: 'Check your email and password'
    })
  }

  // =====================================
  // REGISTER
  // =====================================

  if (path === 'register') {
    if (!name || name.length > 100 || password.length < 12) {
      return send(400, {
        error: 'Enter a name and a password of 12–128 characters'
      })
    }

    const hash = await hashPassword(password)

    try {
      await pool.execute(
        `INSERT INTO users
         (name, email, password_hash)
         VALUES (?, ?, ?)`,
        [name, email, hash]
      )
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return send(409, {
          error: 'Email already registered'
        })
      }

      throw err
    }

    return send(201, {
      ok: true
    })
  }

  // =====================================
  // LOGIN
  // =====================================

  const [[user]] = await pool.execute(
    `SELECT id, name, email, password_hash
     FROM users
     WHERE email = ?`,
    [email]
  )

  if (
    !user ||
    !(await verifyPassword(password, user.password_hash))
  ) {
    return send(401, {
      error: 'Incorrect email or password'
    })
  }

  const token = signToken(user.id)

  const { exp, iat } = verifyToken(token)

  cookie(res, token, exp - iat)

  return send(200, {
    user: {
      id: user.id,
      name: user.name,
      email: user.email
    }
  })
}

