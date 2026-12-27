export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfter: string | null = null) {
    super(message)
    this.name = 'ApiError'
  }
}

export async function apiRequest<T>(path: string, signal?: AbortSignal, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, { ...init, signal, cache: 'no-store', credentials: 'same-origin', headers: {
      Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers,
    } })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ApiError('The backend could not be reached. Check the connection and try again.', 0)
  }
  const contentType = response.headers.get('content-type') ?? ''
  let body: unknown = null
  if (contentType.includes('application/json')) {
    try { body = await response.json() } catch { throw new ApiError('The backend returned invalid JSON.', response.status) }
  }
  if (!response.ok) {
    const message = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error : `Backend request failed (${response.status}).`
    throw new ApiError(message, response.status, response.headers.get('retry-after'))
  }
  return body as T
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function assertMatchDto(value: unknown): asserts value is import('./types').MatchDto {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.lastSequence !== 'number' ||
      !Array.isArray(value.teams) || value.teams.length !== 2 || !Array.isArray(value.innings) ||
      (value.simulatorMatchNumber !== undefined && value.simulatorMatchNumber !== null &&
        (!Number.isSafeInteger(value.simulatorMatchNumber) || (value.simulatorMatchNumber as number) < 0)) ||
      !['genuine', 'simulated'].includes(String(value.dataKind)) ||
      !['scheduled', 'live', 'completed', 'abandoned', 'postponed'].includes(String(value.status))) {
    throw new ApiError('The backend returned a match in an unsupported format.', 502)
  }
  if (!value.teams.every((team) => isRecord(team) && typeof team.code === 'string' && typeof team.name === 'string' && typeof team.shortName === 'string') ||
      !value.innings.every((innings) => isRecord(innings) && Number.isSafeInteger(innings.number) && Number.isSafeInteger(innings.runs) &&
        Number.isSafeInteger(innings.wickets) && Number.isSafeInteger(innings.legalBalls) && typeof innings.overs === 'string')) {
    throw new ApiError('The backend returned a match with invalid team or innings data.', 502)
  }
}

export function isScorecardResponse(value: unknown): value is import('./types').ScorecardResponse {
  return isRecord(value) && typeof value.matchId === 'string' && Array.isArray(value.innings) &&
    value.innings.every((innings) => isRecord(innings) && typeof innings.detailAvailable === 'boolean' &&
      Number.isSafeInteger(innings.number) && Number.isSafeInteger(innings.runs) && Number.isSafeInteger(innings.legalBalls))
}

export { isCommentaryPage } from './commentary-contract'

export function isStatsDto(value: unknown): value is import('./types').StatsDto {
  return isRecord(value) && typeof value.matchId === 'string' && Array.isArray(value.innings) &&
    typeof value.analyticsAvailable === 'boolean' && isRecord(value.deliveryHistory) &&
    Number.isSafeInteger(value.deliveryHistory.deliveryCount) && typeof value.deliveryHistory.completeness === 'string'
}
