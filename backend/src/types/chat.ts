export interface PublicChatMessage {
  id: string
  sequence: string
  text: string
  author: { displayName: string }
  createdAt: string
}

export interface ChatPage {
  matchKey: string
  messages: PublicChatMessage[]
  pagination: {
    limit: number
    direction: 'latest' | 'after' | 'before'
    nextCursor: string | null
    hasMore: boolean
  }
}
