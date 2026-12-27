import type { MatchBallDto } from '../types/match-api'
import type { PublicChatMessage } from '../types/chat'
import type { CommentaryDto } from '../types/match-api'
import { formatOvers } from '../utils/match-mapping'

export interface SubscribedMessage {
  type: 'subscribed'
  matchId: string
  since: number
  replayThrough: number
}

export interface BallMessage {
  type: 'ball'
  matchId: string
  seq: number
  ball: Omit<MatchBallDto, 'sequence' | 'scoreAfterDelivery'>
  score: (NonNullable<MatchBallDto['scoreAfterDelivery']> & { overs: string }) | null
}

export interface ReplayCompleteMessage {
  type: 'replay_complete'
  matchId: string
  throughSequence: number
  lastSentSequence: number
}

export interface ErrorMessage {
  type: 'error'
  code: string
  message: string
}

export interface ChatMessageFrame { type: 'chat_message'; matchId: string; message: PublicChatMessage }
export interface CommentaryFrame { type: 'commentary'; matchId: string; item: CommentaryDto }

export type ServerMessage = SubscribedMessage | BallMessage | ReplayCompleteMessage | ErrorMessage | ChatMessageFrame | CommentaryFrame

export function makeBallMessage(matchId: string, delivery: MatchBallDto): BallMessage {
  const { sequence, scoreAfterDelivery, ...ball } = delivery
  return {
    type: 'ball',
    matchId,
    seq: sequence,
    ball,
    score: scoreAfterDelivery ? { ...scoreAfterDelivery, overs: formatOvers(scoreAfterDelivery.legalBalls) } : null,
  }
}

export function serializeServerMessage(message: ServerMessage): string {
  return JSON.stringify(message)
}
