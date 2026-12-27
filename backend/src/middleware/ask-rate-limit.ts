import type { RequestHandler } from 'express'
import { BoundedRateLimitStore } from './auth-rate-limit'
const store = new BoundedRateLimitStore()
export const askRateLimit: RequestHandler = (request, response, next) => {
  const userId = request.authUser?.id
  if (!userId) { response.status(401).json({ error: 'Authentication required' }); return }
  const result = store.consume([{ key: `ask-user:${userId}`, maximum: 8 }], 60_000)
  if (!result.allowed) { response.setHeader('Retry-After', String(result.retryAfterSeconds)); response.status(429).json({ error: 'Ask rate limit exceeded; try again later' }); return }
  next()
}
