import { ApiError, apiRequest } from './client'
import type {
  LeaderboardResponse,
  PredictionCurrentResponse,
  PredictionHistoryResponse,
  SubmitPredictionRequest,
  SubmitPredictionResponse,
} from './types'
import { isLeaderboardResponse, isPredictionCurrentResponse, isPredictionHistoryResponse, isSubmitPredictionResponse } from '../predictions/contracts'
export { isLeaderboardResponse, isPredictionBucket, isPredictionCurrentResponse, isPredictionHistoryResponse, isSubmitPredictionResponse } from '../predictions/contracts'
const badResponse = (label: string) => new ApiError(`The backend returned an invalid ${label} response.`, 502)

export async function getCurrentPrediction(matchKey: string, signal?: AbortSignal): Promise<PredictionCurrentResponse> {
  const response = await apiRequest<unknown>(`/api/matches/${encodeURIComponent(matchKey)}/predictions/current`, signal)
  if (!isPredictionCurrentResponse(response, matchKey)) throw badResponse('prediction opportunity')
  return response
}

export async function submitPrediction(matchKey: string, target: SubmitPredictionRequest, signal?: AbortSignal): Promise<SubmitPredictionResponse> {
  const response = await apiRequest<unknown>(`/api/matches/${encodeURIComponent(matchKey)}/predictions`, signal, {
    method: 'POST', body: JSON.stringify(target),
  })
  if (!isSubmitPredictionResponse(response, matchKey, target)) throw badResponse('prediction submission')
  return response
}

export async function getPredictionHistory(limit = 25, offset = 0, signal?: AbortSignal): Promise<PredictionHistoryResponse> {
  const response = await apiRequest<unknown>(`/api/predictions/me?limit=${limit}&offset=${offset}`, signal)
  if (!isPredictionHistoryResponse(response) || response.limit !== limit || response.offset !== offset) throw badResponse('prediction history')
  return response
}

export async function getLeaderboard(matchKey?: string, limit = 25, offset = 0, signal?: AbortSignal): Promise<LeaderboardResponse> {
  const path = matchKey
    ? `/api/matches/${encodeURIComponent(matchKey)}/leaderboard?limit=${limit}&offset=${offset}`
    : `/api/leaderboard?limit=${limit}&offset=${offset}`
  const response = await apiRequest<unknown>(path, signal)
  if (!isLeaderboardResponse(response, matchKey) || response.limit !== limit || response.offset !== offset) throw badResponse('leaderboard')
  return response
}
