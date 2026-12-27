import { randomBytes } from 'node:crypto'
import type { Request, RequestHandler, Response } from 'express'
import { createUser, findUserByEmail, type SafeUser } from '../auth/user.repository'
import { serializePublicUser } from '../auth/public-user'
import { issueAccessToken, JwtConfigurationError, loadJwtConfig } from '../auth/jwt'
import { hashPassword, PasswordCapacityError, verifyPassword } from '../auth/password'
import { AuthInputError, parseLoginInput, parseSignupInput } from '../auth/validation'

let dummyPasswordHash: Promise<string> | null = null
function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHash) {
    dummyPasswordHash = hashPassword(randomBytes(32).toString('hex')).catch((error: unknown) => {
      dummyPasswordHash = null
      throw error
    })
  }
  return dummyPasswordHash
}

function fail(response: Response, status: number, message: string): void { response.status(status).json({ error: message }) }
function safeConfiguration(response: Response, error: unknown): boolean {
  if (!(error instanceof JwtConfigurationError)) return false
  fail(response, 503, 'Authentication service is unavailable')
  return true
}
function handleAuthWork(work: (request: Request, response: Response) => Promise<void>): RequestHandler {
  return (request, response, next) => { void work(request, response).catch(next) }
}
function tokenResponse(user: SafeUser, config: ReturnType<typeof loadJwtConfig>) {
  const publicUser = serializePublicUser(user)
  return { user: publicUser, accessToken: issueAccessToken(publicUser.id, config), tokenType: 'Bearer', expiresIn: config.lifetimeSeconds }
}

export const signup = handleAuthWork(async (request, response) => {
  let input
  try { input = parseSignupInput(request.body) }
  catch (error) { fail(response, 400, error instanceof AuthInputError ? error.message : 'Invalid request'); return }
  let config: ReturnType<typeof loadJwtConfig>
  try { config = loadJwtConfig() } catch (error) { if (safeConfiguration(response, error)) return; throw error }
  try {
    const passwordHash = await hashPassword(input.password)
    const user = await createUser({ email: input.email, displayName: input.displayName, passwordHash, role: 'user' })
    response.status(201).json(tokenResponse(user, config))
  } catch (error) {
    if (error instanceof PasswordCapacityError) { response.setHeader('Retry-After', '1'); fail(response, 503, 'Authentication service is busy'); return }
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      fail(response, 409, 'An account with this email already exists')
      return
    }
    fail(response, 503, 'Authentication service is unavailable')
  }
})

export const login = handleAuthWork(async (request, response) => {
  let input
  try { input = parseLoginInput(request.body) }
  catch (error) { fail(response, 400, error instanceof AuthInputError ? error.message : 'Invalid request'); return }
  let config: ReturnType<typeof loadJwtConfig>
  try { config = loadJwtConfig() } catch (error) { if (safeConfiguration(response, error)) return; throw error }
  try {
    const dummyHash = await getDummyPasswordHash()
    const user = await findUserByEmail(input.email)
    const hash = user?.passwordHash ?? dummyHash
    const valid = await verifyPassword(input.password, hash)
    if (!user || !valid || !user.isActive) { fail(response, 401, 'Invalid email or password'); return }
    response.status(200).json(tokenResponse(user, config))
  } catch (error) {
    if (error instanceof PasswordCapacityError) { response.setHeader('Retry-After', '1'); fail(response, 503, 'Authentication service is busy'); return }
    fail(response, 503, 'Authentication service is unavailable')
  }
})

export const currentUser: RequestHandler = (request, response) => {
  if (!request.authUser) { fail(response, 401, 'Authentication required'); return }
  response.status(200).json({ user: serializePublicUser(request.authUser) })
}
