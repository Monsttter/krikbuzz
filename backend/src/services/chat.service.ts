import type { Pool, QueryResultRow } from 'pg'
import type { ChatHistoryQuery } from '../utils/chat-validation'
import { ApiError } from '../errors/api-error'
import { committedChatBus, type CommittedChatBus } from '../realtime/committed-chat-bus'
import type { PublicChatMessage } from '../types/chat'
import { moderateWithTimeout, type ChatModerationProvider, type ChatRejectionCategory, UnconfiguredChatModerationProvider } from './chat-moderation'

interface ChatRow extends QueryResultRow {
  id: string
  room_sequence: string
  content: string
  created_at: Date
  display_name: string
  external_key?: string
}

export type ChatSubmitResult =
  | { status: 'accepted'; message: PublicChatMessage; duplicate: boolean }
  | { status: 'rejected'; category: ChatRejectionCategory }
  | { status: 'unavailable' }
  | { status: 'conflict' }

export interface ChatService {
  getHistory(matchKey: string, query: ChatHistoryQuery): Promise<{
    matchKey: string
    messages: PublicChatMessage[]
    pagination: ChatHistoryQuery & { direction: 'latest' | 'after' | 'before'; nextCursor: string | null; hasMore: boolean }
  }>
  submit(input: { matchKey: string; userId: string; displayName: string; idempotencyKey: string; text: string }): Promise<ChatSubmitResult>
}

function publicMessage(row: ChatRow): PublicChatMessage {
  return {
    id: row.id,
    sequence: row.room_sequence,
    text: row.content,
    author: { displayName: row.display_name },
    createdAt: row.created_at.toISOString(),
  }
}

function isUniqueViolation(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === '23505'
}

export function createChatService(options: {
  pool: Pool
  moderation?: ChatModerationProvider
  publisher?: CommittedChatBus
  moderationTimeoutMs?: number
}): ChatService {
  const moderation = options.moderation ?? new UnconfiguredChatModerationProvider()
  const publisher = options.publisher ?? committedChatBus
  const timeoutMs = options.moderationTimeoutMs ?? 2_000

  async function lookupExisting(userId: string, idempotencyKey: string): Promise<(ChatRow & { external_key: string }) | null> {
    const result = await options.pool.query<ChatRow & { external_key: string }>(
      `SELECT cm.id, cm.room_sequence::text AS room_sequence, cm.content, cm.created_at,
              u.display_name, m.external_key
         FROM chat_messages cm JOIN users u ON u.id = cm.user_id JOIN matches m ON m.id = cm.match_id
        WHERE cm.user_id = $1 AND cm.idempotency_key = $2`, [userId, idempotencyKey],
    )
    return result.rows[0] ?? null
  }

  function existingResult(row: ChatRow & { external_key: string }, matchKey: string, text: string): ChatSubmitResult {
    return row.external_key === matchKey && row.content === text
      ? { status: 'accepted', message: publicMessage(row), duplicate: true }
      : { status: 'conflict' }
  }

  return {
    async getHistory(matchKey, query) {
      const match = await options.pool.query<{ id: string }>('SELECT id FROM matches WHERE external_key = $1', [matchKey])
      if (!match.rows[0]) throw new ApiError(404, 'Match not found')
      const direction = query.after !== null ? 'after' : query.before !== null ? 'before' : 'latest'
      const cursor = query.after ?? query.before
      const comparison = direction === 'after' ? '>' : '<'
      const ordering = direction === 'after' ? 'ASC' : 'DESC'
      const result = cursor === null
        ? await options.pool.query<ChatRow>(
          `SELECT cm.id, cm.room_sequence::text AS room_sequence, cm.content, cm.created_at, u.display_name
             FROM chat_messages cm JOIN users u ON u.id = cm.user_id
            WHERE cm.match_id = $1 ORDER BY cm.room_sequence DESC LIMIT $2`,
          [match.rows[0].id, query.limit + 1],
        )
        : await options.pool.query<ChatRow>(
          `SELECT cm.id, cm.room_sequence::text AS room_sequence, cm.content, cm.created_at, u.display_name
             FROM chat_messages cm JOIN users u ON u.id = cm.user_id
            WHERE cm.match_id = $1 AND cm.room_sequence ${comparison} $2::bigint
            ORDER BY cm.room_sequence ${ordering} LIMIT $3`,
          [match.rows[0].id, cursor, query.limit + 1],
        )
      const hasMore = result.rows.length > query.limit
      let rows = result.rows.slice(0, query.limit)
      if (direction !== 'after') rows = rows.reverse()
      const nextCursor = hasMore && rows.length
        ? direction === 'after' ? rows[rows.length - 1].room_sequence : rows[0].room_sequence
        : null
      return {
        matchKey,
        messages: rows.map(publicMessage),
        pagination: { ...query, direction, nextCursor, hasMore },
      }
    },

    async submit(input) {
      const existing = await lookupExisting(input.userId, input.idempotencyKey)
      if (existing) return existingResult(existing, input.matchKey, input.text)

      const match = await options.pool.query<{ id: string }>('SELECT id FROM matches WHERE external_key = $1', [input.matchKey])
      if (!match.rows[0]) throw new ApiError(404, 'Match not found')

      const decision = await moderateWithTimeout(moderation, input.text, timeoutMs)
      if (decision.status === 'rejected') return { status: 'rejected', category: decision.category }
      if (decision.status === 'unavailable') return { status: 'unavailable' }

      const client = await options.pool.connect()
      let message: PublicChatMessage | null = null
      try {
        await client.query('BEGIN')
        const lockedMatch = await client.query<{ id: string }>('SELECT id FROM matches WHERE id = $1 FOR UPDATE', [match.rows[0].id])
        if (!lockedMatch.rows[0]) throw new ApiError(404, 'Match not found')

        const retry = await client.query<ChatRow & { external_key: string }>(
          `SELECT cm.id, cm.room_sequence::text AS room_sequence, cm.content, cm.created_at,
                  u.display_name, m.external_key
             FROM chat_messages cm JOIN users u ON u.id = cm.user_id JOIN matches m ON m.id = cm.match_id
            WHERE cm.user_id = $1 AND cm.idempotency_key = $2`, [input.userId, input.idempotencyKey],
        )
        if (retry.rows[0]) {
          await client.query('COMMIT')
          return existingResult(retry.rows[0], input.matchKey, input.text)
        }

        const allocated = await client.query<{ last_chat_sequence: string }>(
          'UPDATE matches SET last_chat_sequence = last_chat_sequence + 1 WHERE id = $1 RETURNING last_chat_sequence::text AS last_chat_sequence',
          [match.rows[0].id],
        )
        const inserted = await client.query<ChatRow>(
          `INSERT INTO chat_messages (match_id, user_id, idempotency_key, room_sequence, content)
           VALUES ($1, $2, $3, $4::bigint, $5)
           RETURNING id, room_sequence::text AS room_sequence, content, created_at`,
          [match.rows[0].id, input.userId, input.idempotencyKey, allocated.rows[0].last_chat_sequence, input.text],
        )
        message = publicMessage({ ...inserted.rows[0], display_name: input.displayName })
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        if (isUniqueViolation(error)) {
          const raced = await lookupExisting(input.userId, input.idempotencyKey)
          if (raced) return existingResult(raced, input.matchKey, input.text)
        }
        throw error
      } finally {
        client.release()
      }

      if (!message) throw new Error('Chat message insert did not return a row')
      publisher.publish({ matchKey: input.matchKey, message })
      return { status: 'accepted', message, duplicate: false }
    },
  }
}
