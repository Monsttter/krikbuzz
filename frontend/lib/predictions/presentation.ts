import type { PredictionHistoryItem, PredictionRoundStatus, UserPredictionDto } from '@/lib/api/types'

export function targetKey(matchKey: string, innings: number, over: number): string {
  return `${matchKey}:${innings}:${over}`
}

export function predictionHistoryCacheKey(userId: string | null, limit: number, offset: number) {
  return userId ? ['/api/predictions/me', userId, limit, offset] as const : null
}

export function selectionForTarget<T extends { targetKey: string; bucket: string }>(selection: T | null, currentTargetKey: string | null): T | null {
  return selection?.targetKey === currentTargetKey ? selection : null
}

export function predictionConflictMessage(message: string): 'duplicate' | 'stale' {
  return message.toLowerCase().includes('already') ? 'duplicate' : 'stale'
}

export function canSubmitPrediction(input: {
  userId: string | null
  matchStatus: string
  formatSupported: boolean
  roundStatus: PredictionRoundStatus
  hasRecordedPick: boolean
  busy: boolean
  selected: boolean
}): boolean {
  return Boolean(input.userId && input.matchStatus === 'live' && input.formatSupported &&
    input.roundStatus === 'open' && !input.hasRecordedPick && !input.busy && input.selected)
}

export function predictionRoundLabel(prediction: UserPredictionDto | null): string | null {
  if (!prediction) return null
  if (prediction.status === 'voided' || prediction.roundStatus === 'voided') return 'Voided · no points awarded'
  if (prediction.status === 'settled') return `Settled · ${prediction.result ?? 'result unavailable'} · ${prediction.awardedPoints ?? 0} points`
  if (prediction.roundStatus === 'locked') return 'Locked · awaiting settlement'
  return 'Accepted · pending over start'
}

export function predictionHistoryLabel(item: PredictionHistoryItem): string {
  if (item.status === 'voided') return 'Voided · no points awarded'
  if (item.status === 'pending') return item.roundStatus === 'locked' ? 'Locked · awaiting settlement' : 'Pending · over has not started'
  if (item.result === 'exact') return 'Settled · exact bucket'
  if (item.result === 'adjacent') return 'Settled · adjacent bucket'
  return 'Settled · incorrect bucket'
}
