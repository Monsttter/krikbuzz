import type { MatchBallDto } from '../api/types'

export interface PredictionLifecycleInnings {
  number: number
  targetRuns: number | null
  oversLimit: number | null
}
export interface PredictionLifecycleMatch { status: string; lastSequence: number; innings: PredictionLifecycleInnings[] }

export function predictionLifecycleChange(ball: MatchBallDto, match: PredictionLifecycleMatch | null): {
  opportunity: boolean
  settlement: boolean
} {
  const firstAttempt = ball.deliveryInOver === 1
  const score = ball.scoreAfterDelivery
  if (!score) return { opportunity: firstAttempt, settlement: false }
  const innings = match?.innings.find((item) => item.number === ball.inningsNumber)
  const inningsEnded = score.wickets >= 10 ||
    (innings?.targetRuns !== null && innings?.targetRuns !== undefined && score.runs >= innings.targetRuns) ||
    (innings?.oversLimit !== null && innings?.oversLimit !== undefined && score.legalBalls >= innings.oversLimit * 6)
  const overCompleted = ball.isLegalDelivery && score.legalBalls > 0 && score.legalBalls % 6 === 0
  return { opportunity: firstAttempt || overCompleted || inningsEnded, settlement: overCompleted || inningsEnded }
}
