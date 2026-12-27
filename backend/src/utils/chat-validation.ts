import { ApiError } from '../errors/api-error'

export const MAX_CHAT_MESSAGE_LENGTH = 280
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const UNSAFE_CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u

export interface ChatSubmissionBody { idempotencyKey: string; text: string }

export function parseChatSubmission(value: unknown): ChatSubmissionBody {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(400, 'Request body must be an object')
  const body = value as Record<string, unknown>
  const keys = Object.keys(body)
  if (keys.length !== 2 || !keys.every((key) => key === 'text' || key === 'idempotencyKey')) {
    throw new ApiError(400, 'Request body must contain only idempotencyKey and text')
  }
  if (typeof body.idempotencyKey !== 'string' || !UUID_PATTERN.test(body.idempotencyKey)) {
    throw new ApiError(400, 'idempotencyKey must be a UUID')
  }
  if (typeof body.text !== 'string') throw new ApiError(400, 'text must be a string')
  const text = body.text.normalize('NFC').replace(/\r\n?/g, '\n').trim()
  if (!text) throw new ApiError(400, 'text cannot be empty')
  if ([...text].length > MAX_CHAT_MESSAGE_LENGTH) throw new ApiError(400, `text cannot exceed ${MAX_CHAT_MESSAGE_LENGTH} characters`)
  if (UNSAFE_CONTROL_PATTERN.test(text)) throw new ApiError(400, 'text contains unsupported control characters')
  return { idempotencyKey: body.idempotencyKey.toLowerCase(), text }
}

export interface ChatHistoryQuery { limit: number; after: string | null; before: string | null }

export function parseChatHistoryQuery(query: Record<string, unknown>): ChatHistoryQuery {
  for (const key of Object.keys(query)) if (!['limit', 'after', 'before'].includes(key)) throw new ApiError(400, `Unknown query parameter: ${key}`)
  const parseCursor = (value: unknown, name: string): string | null => {
    if (value === undefined) return null
    if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > 9_223_372_036_854_775_807n) {
      throw new ApiError(400, `${name} must be a positive message sequence`)
    }
    return value
  }
  const parseLimit = (value: unknown): number => {
    if (value === undefined) return 50
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new ApiError(400, 'limit must be an integer between 1 and 100')
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number < 1 || number > 100) throw new ApiError(400, 'limit must be an integer between 1 and 100')
    return number
  }
  const after = parseCursor(query.after, 'after')
  const before = parseCursor(query.before, 'before')
  if (after !== null && before !== null) throw new ApiError(400, 'after and before cannot be used together')
  return { limit: parseLimit(query.limit), after, before }
}
