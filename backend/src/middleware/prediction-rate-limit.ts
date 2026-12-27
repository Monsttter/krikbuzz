import type { RequestHandler } from 'express'
import { BoundedRateLimitStore } from './auth-rate-limit'

const store = new BoundedRateLimitStore()

/** Single-process write protection, consistent with the existing auth limiter. */
export const predictionSubmissionRateLimit: RequestHandler = (request, response, next) => {
  const ip = request.socket.remoteAddress ?? 'unknown'
  const userId = request.authUser?.id ?? 'unauthenticated'
  const result = store.consume([
    { key: `prediction-ip:${ip}`, maximum: 60 },
    { key: `prediction-user:${userId}`, maximum: 20 },
  ], 60_000)
  if (!result.allowed) {
    response.setHeader('Retry-After', String(result.retryAfterSeconds))
    response.status(429).json({ error: 'Too many prediction submissions; try again later' })
    return
  }
  next()
}
