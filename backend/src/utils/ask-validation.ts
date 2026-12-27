import { ApiError } from '../errors/api-error'

export function validateAskQuestion(value: unknown): string {
  if (typeof value !== 'string') throw new ApiError(400, 'Question must be a string')
  const question = value.normalize('NFC').trim()
  if (!question || [...question].length > 160 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(question)) {
    throw new ApiError(400, 'Question must be 1–160 characters')
  }
  return question
}
