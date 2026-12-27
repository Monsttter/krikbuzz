import type { RequestHandler } from 'express'
import { normalizeEmail } from '../auth/validation'

interface Bucket { count: number; expiresAt: number }
interface Limit { key: string; maximum: number }
export interface RateLimitDecision { allowed: boolean; retryAfterSeconds: number }

export class BoundedRateLimitStore {
  private readonly buckets = new Map<string, Bucket>()
  constructor(private readonly maximumKeys = 10_000) {}

  consume(limits: Limit[], windowMs: number, now = Date.now()): RateLimitDecision {
    for (const [key, bucket] of this.buckets) if (bucket.expiresAt <= now) this.buckets.delete(key)
    let retryAfterMs = 0
    for (const limit of limits) {
      const bucket = this.buckets.get(limit.key)
      if (bucket && bucket.count >= limit.maximum) retryAfterMs = Math.max(retryAfterMs, bucket.expiresAt - now)
    }
    if (retryAfterMs > 0) return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1_000)) }
    const newKeys = limits.filter((limit) => !this.buckets.has(limit.key)).length
    if (this.buckets.size + newKeys > this.maximumKeys) return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(windowMs / 1_000)) }
    for (const limit of limits) {
      const bucket = this.buckets.get(limit.key)
      if (bucket) bucket.count += 1
      else this.buckets.set(limit.key, { count: 1, expiresAt: now + windowMs })
    }
    return { allowed: true, retryAfterSeconds: 0 }
  }

  get size(): number { return this.buckets.size }
}

export interface AuthRatePolicy {
  windowMs: number
  maxPerIp: number
  maxPerIpAndAccount: number
}

export function createAuthRateLimiter(policy: AuthRatePolicy, store = new BoundedRateLimitStore()): RequestHandler {
  return (request, response, next) => {
    const ip = request.socket.remoteAddress ?? 'unknown'
    let account = 'invalid'
    try { account = normalizeEmail((request.body as Record<string, unknown> | undefined)?.email) }
    catch { /* malformed email requests share a bounded invalid-account bucket */ }
    const decision = store.consume([
      { key: `ip:${ip}`, maximum: policy.maxPerIp },
      { key: `ip-account:${ip}:${account}`, maximum: policy.maxPerIpAndAccount },
    ], policy.windowMs)
    if (!decision.allowed) {
      response.setHeader('Retry-After', String(decision.retryAfterSeconds))
      response.status(429).json({ error: 'Too many authentication attempts; try again later' })
      return
    }
    next()
  }
}

export const signupRateLimit = createAuthRateLimiter({ windowMs: 60 * 60_000, maxPerIp: 20, maxPerIpAndAccount: 3 })
export const loginRateLimit = createAuthRateLimiter({ windowMs: 15 * 60_000, maxPerIp: 60, maxPerIpAndAccount: 8 })
