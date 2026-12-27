import type { ChatMessageDto } from '../api/types'

export function mergeChatMessages(current: ChatMessageDto[], incoming: ChatMessageDto[], maximum = 500): ChatMessageDto[] {
  const byId = new Map(current.map((message) => [message.id, message]))
  for (const message of incoming) byId.set(message.id, message)
  return [...byId.values()].sort((a, b) => BigInt(a.sequence) < BigInt(b.sequence) ? -1 : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : 0).slice(-maximum)
}

export function latestChatCursor(messages: ChatMessageDto[]): string | null {
  return messages.length ? messages[messages.length - 1].sequence : null
}
