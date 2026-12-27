import type { CommentaryDto, CommentaryPage } from './types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isCommentaryDeliveryPosition(value: unknown): value is NonNullable<CommentaryDto['delivery']> {
  if (!isRecord(value) || !Number.isSafeInteger(value.inningsNumber) || (value.inningsNumber as number) < 1 ||
      !Number.isSafeInteger(value.attempt) || (value.attempt as number) < 1 || typeof value.notation !== 'string' ||
      !/^[1-9]\d*\.[1-9]\d*$/.test(value.notation)) return false
  return Number(value.notation.split('.')[1]) === value.attempt &&
    (value.batter === null || typeof value.batter === 'string') && (value.bowler === null || typeof value.bowler === 'string')
}

export function isCommentaryPage(value: unknown): value is CommentaryPage {
  return isRecord(value) && typeof value.matchId === 'string' && Array.isArray(value.items) &&
    value.items.every((item) => isRecord(item) && typeof item.id === 'string' && typeof item.text === 'string' &&
      ['delivery', 'innings_break', 'match_event', 'general'].includes(String(item.entryType)) &&
      typeof item.aiGenerated === 'boolean' && ['ai', 'ai_assisted_template', 'deterministic', 'manual'].includes(String(item.source)) &&
      (item.aiGenerated === (item.source === 'ai' || item.source === 'ai_assisted_template')) && typeof item.occurredAt === 'string' && Number.isFinite(Date.parse(item.occurredAt)) &&
      (item.deliverySequence === null || (Number.isSafeInteger(item.deliverySequence) && (item.deliverySequence as number) > 0)) &&
      (item.delivery === null || isCommentaryDeliveryPosition(item.delivery))) &&
    (value.nextCursor === null || typeof value.nextCursor === 'string') && typeof value.hasMore === 'boolean'
}
