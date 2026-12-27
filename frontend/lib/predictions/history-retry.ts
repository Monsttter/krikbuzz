/** Retry only transient history failures, at most three times with capped exponential delay. */
export function historyRetryDelayMs(status: number, retryCount: number, retryAfter: string | null = null): number | null {
  if (!Number.isSafeInteger(retryCount) || retryCount < 1 || retryCount > 3) return null
  if (status !== 0 && status !== 429 && status < 500) return null
  if (status === 429 && retryAfter) {
    const seconds = Number(retryAfter)
    const dateDelay = Date.parse(retryAfter) - Date.now()
    const requested = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1_000 : dateDelay
    if (Number.isFinite(requested) && requested > 0) return Math.min(Math.max(1_000, requested), 30_000)
  }
  return Math.min(1_000 * 2 ** (retryCount - 1), 8_000)
}
