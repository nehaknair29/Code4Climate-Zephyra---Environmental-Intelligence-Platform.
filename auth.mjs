import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import argon2 from 'argon2'
import dotenv from 'dotenv'
import jwt from 'jsonwebtoken'

dotenv.config({
  path: fileURLToPath(new URL('./.env', import.meta.url)),
  quiet: true
})

const secret = process.env.JWT_SECRET
const expiresIn = process.env.JWT_EXPIRES_IN || '1h'
const algorithm = 'HS256'

if (!secret || Buffer.byteLength(secret) < 32) {
  throw new Error('JWT_SECRET must contain at least 32 bytes')
}

export function hashPassword(password) {
  return argon2.hash(password, { type: argon2.argon2id })
}

export function verifyPassword(password, passwordHash) {
  return argon2.verify(passwordHash, password)
}

export function signToken(userId) {
  return jwt.sign({}, secret, {
    algorithm,
    expiresIn,
    subject: String(userId)
  })
}

export function verifyToken(token) {
  return jwt.verify(token, secret, { algorithms: [algorithm] })
}

if (import.meta.main) {
  const password = randomBytes(32).toString('hex')
  const hash = await hashPassword(password)
  assert.equal(await verifyPassword(password, hash), true)
  assert.equal(await verifyPassword('incorrect-password', hash), false)
  console.log('Password hashing and verification passed.')

  const claims = verifyToken(signToken('self-test'))
  assert.equal(claims.sub, 'self-test')
  assert.ok(claims.exp > claims.iat)
  console.log('JWT signing and verification passed.')
}
