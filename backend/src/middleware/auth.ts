import type { RequestHandler } from 'express'
import { findActiveUserById, type UserRole } from '../auth/user.repository'
import { hasRole } from '../auth/authorization'
import { JwtConfigurationError, loadJwtConfig, parseBearerHeader, verifyAccessToken } from '../auth/jwt'

async function authenticate(request: Parameters<RequestHandler>[0], response: Parameters<RequestHandler>[1], next: Parameters<RequestHandler>[2], optional: boolean): Promise<void> {
  const token = parseBearerHeader(request.get('authorization'))
  if (!token) {
    if (optional && !request.get('authorization')) { next(); return }
    response.status(401).json({ error: 'Authentication required' }); return
  }
  let userId: string
  try { userId = verifyAccessToken(token, loadJwtConfig()) }
  catch (error) {
    if (error instanceof JwtConfigurationError) { response.status(503).json({ error: 'Authentication service is unavailable' }); return }
    response.status(401).json({ error: 'Authentication required' })
    return
  }
  try {
    const user = await findActiveUserById(userId)
    if (!user) { response.status(401).json({ error: 'Authentication required' }); return }
    request.authUser = user
    next()
  } catch {
    response.status(503).json({ error: 'Authentication service is unavailable' })
  }
}

export const requireAuth: RequestHandler = (request, response, next) => { void authenticate(request, response, next, false) }
export const optionalAuth: RequestHandler = (request, response, next) => { void authenticate(request, response, next, true) }

export function requireRole(role: UserRole): RequestHandler {
  return (request, response, next) => {
    if (!request.authUser) { response.status(401).json({ error: 'Authentication required' }); return }
    if (!hasRole(request.authUser.role, role)) { response.status(403).json({ error: 'Forbidden' }); return }
    next()
  }
}

export const requireAdmin = requireRole('admin')
