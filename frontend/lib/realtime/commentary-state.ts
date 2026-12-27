import type { CommentaryDto } from '../api/types'

export function mergeCommentaryItems(current: CommentaryDto[], incoming: CommentaryDto[]): CommentaryDto[] {
  const byId = new Map(current.map((item) => [item.id, item]))
  for (const item of incoming) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => {
    if (a.deliverySequence !== null && b.deliverySequence !== null) {
      return a.deliverySequence > b.deliverySequence ? -1 : a.deliverySequence < b.deliverySequence ? 1 : a.id.localeCompare(b.id)
    }
    if (a.deliverySequence !== null) return -1
    if (b.deliverySequence !== null) return 1
    return b.occurredAt.localeCompare(a.occurredAt) || b.id.localeCompare(a.id)
  })
}

export function commentaryCursor(item: Pick<CommentaryDto, 'id' | 'occurredAt'>): string {
  return btoa(JSON.stringify({ occurredAt: item.occurredAt, id: item.id })).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function commentaryPositionLabel(item: Pick<CommentaryDto, 'delivery'>): string | null {
  if (!item.delivery || !Number.isSafeInteger(item.delivery.inningsNumber) || !Number.isSafeInteger(item.delivery.attempt) ||
      item.delivery.inningsNumber < 1 || item.delivery.attempt < 1 || !/^\d+\.\d+$/.test(item.delivery.notation)) return null
  return `Innings ${item.delivery.inningsNumber} · event position ${item.delivery.notation} · attempt ${item.delivery.attempt}`
}
