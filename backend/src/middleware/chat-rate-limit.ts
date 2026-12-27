export interface ChatRateLimitDecision { allowed: boolean; retryAfterSeconds: number }

/** Rolling per-user limiter; consume is synchronous so concurrent JS requests cannot pass a stale check. */
export class ChatRateLimitStore {
  private readonly attempts = new Map<string, number[]>()

  constructor(private readonly maximumUsers = 10_000, private readonly maximumAttempts = 5, private readonly windowMs = 10_000) {}

  consume(userId: string, now = Date.now()): ChatRateLimitDecision {
    const cutoff = now - this.windowMs
    let earliestExpiry = Number.POSITIVE_INFINITY
    for (const [key, timestamps] of this.attempts) {
      const retained = timestamps.filter((timestamp) => timestamp > cutoff)
      if (retained.length) {
        this.attempts.set(key, retained)
        earliestExpiry = Math.min(earliestExpiry, retained[0] + this.windowMs)
      } else {
        this.attempts.delete(key)
      }
    }

    let timestamps = this.attempts.get(userId)
    if (!timestamps) {
      if (this.attempts.size >= this.maximumUsers) {
        const retryMs = Number.isFinite(earliestExpiry) ? earliestExpiry - now : this.windowMs
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1_000)) }
      }
      timestamps = []
    }
    if (timestamps.length >= this.maximumAttempts) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((timestamps[0] + this.windowMs - now) / 1_000)) }
    }
    timestamps.push(now)
    this.attempts.set(userId, timestamps)
    return { allowed: true, retryAfterSeconds: 0 }
  }

  get size(): number { return this.attempts.size }
}

export function createChatRateLimitMiddleware(store = new ChatRateLimitStore()) {
  return (request: import('express').Request, response: import('express').Response, next: import('express').NextFunction): void => {
    const userId = request.authUser?.id
    if (!userId) { response.status(401).json({ error: 'Authentication required' }); return }
    const decision = store.consume(userId)
    if (!decision.allowed) {
      response.setHeader('Retry-After', String(decision.retryAfterSeconds))
      response.status(429).json({ error: 'Chat rate limit exceeded; try again later' })
      return
    }
    next()
  }
}

export const chatRateLimit = createChatRateLimitMiddleware()
