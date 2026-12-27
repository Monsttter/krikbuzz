export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const
export type PredictionBucket = typeof PREDICTION_BUCKETS[number]
export type PredictionResult = 'exact' | 'adjacent' | 'incorrect'

/** Resolve the imminent over without treating aggregate-only past balls as delivery history. */
export function eligibleTargetOver(legalBalls: number, lastDeliveryOver: number | null): number {
  if (!Number.isSafeInteger(legalBalls) || legalBalls < 0 || (lastDeliveryOver !== null && (!Number.isSafeInteger(lastDeliveryOver) || lastDeliveryOver < 1))) {
    throw new RangeError('innings delivery position is invalid')
  }
  if (lastDeliveryOver !== null) return lastDeliveryOver + 1
  if (legalBalls === 0) return 1
  const completedOvers = Math.floor(legalBalls / 6)
  return completedOvers + (legalBalls % 6 === 0 ? 1 : 2)
}

export function bucketForRuns(runs: number): PredictionBucket {
  if (!Number.isSafeInteger(runs) || runs < 0) throw new RangeError('runs must be a nonnegative integer')
  if (runs <= 5) return '0-5'
  if (runs <= 10) return '6-10'
  return '11+'
}

export function scorePrediction(predicted: PredictionBucket, actual: PredictionBucket): {
  result: PredictionResult
  points: 0 | 3 | 10
} {
  const predictedIndex = PREDICTION_BUCKETS.indexOf(predicted)
  const actualIndex = PREDICTION_BUCKETS.indexOf(actual)
  if (predictedIndex < 0 || actualIndex < 0) throw new RangeError('bucket is unsupported')
  const distance = Math.abs(predictedIndex - actualIndex)
  return distance === 0
    ? { result: 'exact', points: 10 }
    : distance === 1
      ? { result: 'adjacent', points: 3 }
      : { result: 'incorrect', points: 0 }
}
