import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import jwt from 'jsonwebtoken'
import test from 'node:test'
import { issueAccessToken, loadJwtConfig, parseBearerHeader, verifyAccessToken } from '../src/auth/jwt'
import { hasRole } from '../src/auth/authorization'
import { serializePublicUser } from '../src/auth/public-user'
import { hashPassword, passwordHashParameters, validatePassword, verifyPassword } from '../src/auth/password'
import { normalizeEmail, parseLoginInput, parseSignupInput, parseSimulatorAction } from '../src/auth/validation'
import { BoundedRateLimitStore } from '../src/middleware/auth-rate-limit'
import { parseHttpPort, safeListenErrorCode } from '../src/config/server'

const secret = randomBytes(48).toString('base64url')
const config = loadJwtConfig({ JWT_SECRET: secret })
const userId = '00000000-0000-4000-8000-000000000001'

test('normalizes email and strictly validates signup, login and privileged-field attempts', () => {
  assert.equal(normalizeEmail('  FAN@Example.COM '), 'fan@example.com')
  assert.deepEqual(parseSignupInput({ email: 'FAN@example.com', displayName: ' Cricket Fan ', password: 'long password 🏏' }), {
    email: 'fan@example.com', displayName: 'Cricket Fan', password: 'long password 🏏',
  })
  assert.deepEqual(parseLoginInput({ email: 'FAN@example.com', password: 'long password 🏏' }), {
    email: 'fan@example.com', password: 'long password 🏏',
  })
  assert.throws(() => parseSignupInput({ email: 'fan@example.com', displayName: 'Fan', password: 'long password', role: 'admin' }), /unsupported or missing fields/)
  assert.throws(() => parseLoginInput({ email: 'fan@example.com', password: 'long password', token: 'x' }), /unsupported or missing fields/)
  assert.throws(() => normalizeEmail('not-an-email'), /Email is invalid/)
})

test('scrypt password hashes use random salts, preserve spaces and Unicode, and reject malformed values', async () => {
  const password = '  cricket fan 🏏  '
  const first = await hashPassword(password)
  const second = await hashPassword(password)
  assert.notEqual(first, second)
  assert.equal(await verifyPassword(password, first), true)
  assert.equal(await verifyPassword('wrong cricket fan 🏏', first), false)
  assert.equal(await verifyPassword(password, '$scrypt$N=16$broken$hash'), false)
  assert.equal(await verifyPassword('too short', first), false)
  assert.match(first, /^\$scrypt\$N=32768,r=8,p=1\$/)
  assert.equal(passwordHashParameters.maxConcurrent, 2)
  assert.throws(() => validatePassword('short'))
  assert.throws(() => validatePassword('x'.repeat(1_025)))
  assert.doesNotThrow(() => validatePassword('   unicode 🏏 password   '))
})

test('JWT requires high-entropy configuration and verifies claims, tampering and algorithm restrictions', () => {
  assert.throws(() => loadJwtConfig({}), /Authentication is not configured/)
  assert.throws(() => loadJwtConfig({ JWT_SECRET: 'a'.repeat(64) }), /high-entropy/)
  assert.throws(() => loadJwtConfig({ JWT_SECRET: secret, JWT_ACCESS_TOKEN_TTL_SECONDS: '10' }), /between/)
  const token = issueAccessToken(userId, config, 1_800_000_000)
  assert.equal(verifyAccessToken(token, config, 1_800_000_010), userId)
  assert.throws(() => verifyAccessToken(token, config, 1_800_000_000 + config.lifetimeSeconds + 1), /invalid/)
  assert.throws(() => verifyAccessToken(`${token.slice(0, -1)}x`, config), /invalid/)
  assert.throws(() => verifyAccessToken(token, { ...config, issuer: 'other' }), /invalid/)
  assert.throws(() => verifyAccessToken(token, { ...config, audience: 'other' }), /invalid/)
  const unsupported = jwt.sign({ sub: userId }, config.secret, { algorithm: 'HS384', issuer: config.issuer, audience: config.audience, expiresIn: 60 })
  assert.throws(() => verifyAccessToken(unsupported, config), /invalid/)
  assert.throws(() => issueAccessToken('not-a-uuid', config), /identifier is invalid/)
})

test('JWT defaults to a 24-hour lifetime and honors the existing bounded TTL setting', () => {
  assert.equal(loadJwtConfig({ JWT_SECRET: secret }).lifetimeSeconds, 86_400)
  assert.equal(loadJwtConfig({ JWT_SECRET: secret, JWT_ACCESS_TOKEN_TTL_SECONDS: '900' }).lifetimeSeconds, 900)
  assert.equal(loadJwtConfig({ JWT_SECRET: secret, JWT_ACCESS_TOKEN_TTL_SECONDS: '43200' }).lifetimeSeconds, 43_200)
})

test('bearer parsing and role checks fail closed', () => {
  assert.equal(parseBearerHeader(`Bearer ${issueAccessToken(userId, config)}`) !== null, true)
  assert.equal(parseBearerHeader(undefined), null)
  assert.equal(parseBearerHeader('Basic abc'), null)
  assert.equal(parseBearerHeader('Bearer token extra'), null)
  assert.equal(parseBearerHeader('Bearer abc?query=1'), null)
  assert.equal(hasRole('user', 'admin'), false)
  assert.equal(hasRole('admin', 'admin'), true)
  assert.equal(hasRole('admin', 'user'), true)
})

test('public user serialization explicitly drops runtime authentication fields', () => {
  const internal = {
    id: userId, email: 'fan@example.com', displayName: 'Fan', role: 'user', createdAt: new Date('2026-01-01T00:00:00.000Z'),
    passwordHash: '$scrypt$private', password_hash: '$scrypt$db-private', password: 'plaintext', isActive: true,
    unexpected: 'not public',
  }
  const publicUser = serializePublicUser(internal)
  assert.deepEqual(Object.keys(publicUser).sort(), ['createdAt', 'displayName', 'email', 'id', 'role'])
  assert.deepEqual(publicUser, { id: userId, email: 'fan@example.com', displayName: 'Fan', role: 'user', createdAt: '2026-01-01T00:00:00.000Z' })
})

test('authentication rate buckets expire and have bounded key growth', () => {
  const store = new BoundedRateLimitStore(2)
  assert.deepEqual(store.consume([{ key: 'ip:a', maximum: 2 }], 1_000, 100), { allowed: true, retryAfterSeconds: 0 })
  assert.equal(store.consume([{ key: 'ip:a', maximum: 2 }], 1_000, 101).allowed, true)
  assert.deepEqual(store.consume([{ key: 'ip:a', maximum: 2 }], 1_000, 102), { allowed: false, retryAfterSeconds: 1 })
  assert.equal(store.consume([{ key: 'ip:b', maximum: 1 }], 1_000, 1_101).allowed, true)
  assert.equal(store.consume([{ key: 'ip:c', maximum: 1 }], 1_000, 1_102).allowed, true)
  assert.equal(store.consume([{ key: 'ip:d', maximum: 1 }], 1_000, 1_103).allowed, false)
  assert.ok(store.size <= 2)
})

test('admin simulation requests are explicit and startup settings reject malformed ports', () => {
  assert.equal(parseSimulatorAction({ action: 'start' }), 'start')
  assert.equal(parseSimulatorAction({ action: 'stop' }), 'stop')
  assert.equal(parseSimulatorAction({ action: 'step' }), 'step')
  assert.throws(() => parseSimulatorAction({ action: 'reset' }), /must be start, stop or step/)
  assert.throws(() => parseSimulatorAction({ action: 'start', matchId: 'demo' }), /unsupported or missing fields/)
  assert.equal(parseHttpPort(undefined), 4_000)
  assert.equal(parseHttpPort('65535'), 65_535)
  assert.throws(() => parseHttpPort('4000oops'))
  assert.throws(() => parseHttpPort('70000'))
  assert.equal(safeListenErrorCode({ code: 'EADDRINUSE' }), 'EADDRINUSE')
})
