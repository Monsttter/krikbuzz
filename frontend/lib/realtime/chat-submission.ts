export interface ChatAttempt { text: string; key: string; afterSequence: string }
export interface ChatSubmitFailure { message: string; retryable: boolean; clearKey: boolean; retryAfter: string | null }

export function canSubmitChat(userId: string | null, authLoading: boolean, text: string, sending: boolean): boolean {
  const length = [...text.trim()].length
  return Boolean(userId) && !authLoading && !sending && length > 0 && length <= 280
}

export function createChatAttempt(text: string, afterSequence: string, existing: ChatAttempt | null, explicitRetry: boolean): ChatAttempt {
  if (explicitRetry && existing?.text === text) return existing
  return { text, afterSequence, key: crypto.randomUUID() }
}

export function mapChatSubmitFailure(error: unknown): ChatSubmitFailure {
  const apiError = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
    ? error as { status: number; retryAfter?: string | null; message?: string } : null
  if (!apiError) return { message: 'The result is uncertain. Retry safely with the same message.', retryable: true, clearKey: false, retryAfter: null }
  if (apiError.status === 401) return { message: 'Your session expired. Sign in again to send this message.', retryable: false, clearKey: false, retryAfter: null }
  if (apiError.status === 409) return { message: 'This retry key was used for different content. Edit your message to send it as a new message.', retryable: false, clearKey: false, retryAfter: null }
  if (apiError.status === 422) return { message: 'This message was not approved by moderation. Please rephrase it.', retryable: false, clearKey: true, retryAfter: null }
  if (apiError.status === 429) return { message: 'You are sending messages too quickly. Please wait before trying again.', retryable: false, clearKey: false, retryAfter: apiError.retryAfter ?? null }
  if (apiError.status === 503) return { message: 'Moderation is temporarily unavailable. Your message was not sent.', retryable: false, clearKey: false, retryAfter: null }
  if (apiError.status === 0) return { message: 'The result is uncertain. Retry safely with the same message.', retryable: true, clearKey: false, retryAfter: null }
  return { message: apiError.message ?? 'The message could not be sent.', retryable: false, clearKey: false, retryAfter: null }
}
