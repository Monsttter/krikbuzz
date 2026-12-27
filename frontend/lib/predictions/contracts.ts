import type { LeaderboardResponse, PredictionBucket, PredictionCurrentResponse, PredictionHistoryResponse, PredictionResult, PredictionRoundStatus, SubmitPredictionRequest, SubmitPredictionResponse, UserPredictionStatus } from '../api/types'

const buckets: readonly PredictionBucket[] = ['0-5', '6-10', '11+']
const roundStatuses: readonly PredictionRoundStatus[] = ['open', 'locked', 'settled', 'voided']
const predictionStatuses: readonly UserPredictionStatus[] = ['pending', 'settled', 'voided']
const results: readonly PredictionResult[] = ['exact', 'adjacent', 'incorrect']
function record(value: unknown): value is Record<string, any> { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function positive(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) > 0 }
function nonnegative(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0 }
function iso(value: unknown): value is string { return typeof value === 'string' && Number.isFinite(Date.parse(value)) }
export function isPredictionBucket(value: unknown): value is PredictionBucket { return typeof value === 'string' && buckets.includes(value as PredictionBucket) }

function validUserPrediction(value: unknown): boolean {
  if (value === null) return true
  return record(value) && isPredictionBucket(value.bucket) && predictionStatuses.includes(value.status as UserPredictionStatus) &&
    roundStatuses.includes(value.roundStatus as PredictionRoundStatus) &&
    (value.result === null || results.includes(value.result as PredictionResult)) &&
    (value.awardedPoints === null || [0, 3, 10].includes(value.awardedPoints as number)) && iso(value.createdAt) &&
    (value.settledAt === null || iso(value.settledAt))
}

export function isPredictionCurrentResponse(value: unknown, expectedMatchKey?: string): value is PredictionCurrentResponse {
  if (!record(value) || typeof value.matchKey !== 'string' || (expectedMatchKey !== undefined && value.matchKey !== expectedMatchKey) ||
      !['genuine', 'simulated'].includes(String(value.dataKind))) return false
  if (value.opportunity === null) return true
  const opportunity = value.opportunity
  return record(opportunity) && positive(opportunity.innings) && positive(opportunity.over) &&
    Array.isArray(opportunity.buckets) && opportunity.buckets.length === 3 && opportunity.buckets.every((bucket, index) => bucket === buckets[index]) &&
    roundStatuses.includes(opportunity.status as PredictionRoundStatus) && validUserPrediction(opportunity.existingPrediction) &&
    (opportunity.settlement === null || (record(opportunity.settlement) && nonnegative(opportunity.settlement.actualRuns) &&
      isPredictionBucket(opportunity.settlement.actualBucket) && iso(opportunity.settlement.settledAt)))
}

export function isSubmitPredictionResponse(value: unknown, matchKey: string, target: SubmitPredictionRequest): value is SubmitPredictionResponse {
  if (!record(value) || value.matchKey !== matchKey || !record(value.prediction)) return false
  return value.prediction.innings === target.innings && value.prediction.over === target.over && value.prediction.bucket === target.bucket && value.prediction.status === 'pending'
}

export function isPredictionHistoryResponse(value: unknown): value is PredictionHistoryResponse {
  if (!record(value) || !Array.isArray(value.predictions) || !positive(value.limit) || !nonnegative(value.offset)) return false
  return value.predictions.every((item: unknown) => {
    if (!record(item) || typeof item.matchKey !== 'string' || !positive(item.innings) || !positive(item.over) || !isPredictionBucket(item.bucket) ||
        !predictionStatuses.includes(item.status as UserPredictionStatus) || !roundStatuses.includes(item.roundStatus as PredictionRoundStatus) ||
        (item.result !== null && !results.includes(item.result as PredictionResult)) ||
        (item.awardedPoints !== null && ![0, 3, 10].includes(item.awardedPoints as number)) || !iso(item.createdAt) ||
        (item.settledAt !== null && !iso(item.settledAt))) return false
    if (item.status === 'settled') return item.roundStatus === 'settled' && item.result !== null && [0, 3, 10].includes(item.awardedPoints as number) && nonnegative(item.actualRuns) && isPredictionBucket(item.actualBucket)
    if (item.status === 'voided') return item.roundStatus === 'voided' && item.result === null && item.awardedPoints === 0 && item.actualRuns === null && item.actualBucket === null
    return item.result === null && item.awardedPoints === null && item.actualRuns === null && item.actualBucket === null
  })
}

export function isLeaderboardResponse(value: unknown, matchKey?: string): value is LeaderboardResponse {
  if (!record(value) || !record(value.scope) || !Array.isArray(value.entries) || !positive(value.limit) || !nonnegative(value.offset)) return false
  if (matchKey === undefined ? value.scope.type !== 'global' : value.scope.type !== 'match' || value.scope.matchKey !== matchKey) return false
  return value.entries.every((entry: unknown) => record(entry) && positive(entry.rank) && typeof entry.displayName === 'string' &&
    nonnegative(entry.points) && nonnegative(entry.settledPredictions) && nonnegative(entry.exactPredictions) && nonnegative(entry.adjacentPredictions) &&
    entry.exactPredictions + entry.adjacentPredictions <= entry.settledPredictions)
}
