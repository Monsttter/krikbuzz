import { apiRequest, isRecord, ApiError } from './client'
import type { ChatHistoryResponse, ChatMessageDto, SubmitChatResponse } from './types'

function isChatMessage(value: unknown): value is ChatMessageDto {
  return isRecord(value) && typeof value.id === 'string' && typeof value.sequence === 'string' && /^[1-9]\d{0,18}$/.test(value.sequence) &&
    typeof value.text === 'string' && value.text.length <= 280 && isRecord(value.author) && typeof value.author.displayName === 'string' &&
    typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt))
}

export async function getChatHistory(matchKey: string, options: { limit?: number; after?: string; before?: string } = {}, signal?: AbortSignal): Promise<ChatHistoryResponse> {
  const query = new URLSearchParams()
  if (options.limit) query.set('limit', String(options.limit))
  if (options.after) query.set('after', options.after)
  if (options.before) query.set('before', options.before)
  const result = await apiRequest<unknown>(`/api/matches/${encodeURIComponent(matchKey)}/chat${query.size ? `?${query}` : ''}`, signal)
  if (!isRecord(result) || result.matchKey !== matchKey || !Array.isArray(result.messages) ||
      !isRecord(result.pagination) || !Number.isSafeInteger(result.pagination.limit) ||
      !['latest', 'after', 'before'].includes(String(result.pagination.direction)) ||
      !(result.pagination.nextCursor === null || typeof result.pagination.nextCursor === 'string') || typeof result.pagination.hasMore !== 'boolean' ||
      !result.messages.every(isChatMessage)) throw new ApiError('The backend returned an invalid chat history.', 502)
  return result as unknown as ChatHistoryResponse
}

export async function submitChat(matchKey: string, input: { idempotencyKey: string; text: string }, signal?: AbortSignal): Promise<SubmitChatResponse> {
  const result = await apiRequest<unknown>(`/api/matches/${encodeURIComponent(matchKey)}/chat`, signal, {
    method: 'POST', body: JSON.stringify(input),
  })
  if (!isRecord(result) || result.matchKey !== matchKey || !isChatMessage(result.message) || typeof result.duplicate !== 'boolean') {
    throw new ApiError('The backend returned an invalid chat submission response.', 502)
  }
  return result as unknown as SubmitChatResponse
}
