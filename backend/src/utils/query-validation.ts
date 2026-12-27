import { ApiError } from '../errors/api-error'
import type { MatchFilters } from '../repositories/match.repository'

const allowedListKeys = new Set(['status', 'dataKind', 'competition', 'team', 'format', 'q', 'limit'])

function bad(message: string): never {
  throw new ApiError(400, message)
}

function singleString(value: unknown, name: string, maxLength: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return bad(`${name} must be a single string`)
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength) return bad(`${name} is invalid`)
  return trimmed
}

function parseLimit(value: unknown, fallback: number, maximum: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return bad('limit must be a positive integer')
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) return bad(`limit must be between 1 and ${maximum}`)
  return parsed
}

export function validateMatchListQuery(query: Record<string, unknown>): MatchFilters {
  for (const key of Object.keys(query)) if (!allowedListKeys.has(key)) bad(`Unknown query parameter: ${key}`)

  let statuses: string[] | undefined
  if (query.status !== undefined) {
    const values = Array.isArray(query.status) ? query.status : [query.status]
    if (!values.length || values.some((value) => typeof value !== 'string')) return bad('status must contain string values')
    statuses = values.flatMap((value) => (value as string).split(',')).map((value) => value.trim())
    if (statuses.some((value) => !value)) return bad('status contains an empty value')
    statuses = [...new Set(statuses)]
    const allowed = new Set(['scheduled', 'live', 'completed', 'abandoned', 'postponed'])
    if (statuses.some((value) => !allowed.has(value))) return bad('status contains an unsupported value')
  }

  const dataKind = singleString(query.dataKind, 'dataKind', 16)
  if (dataKind && dataKind !== 'genuine' && dataKind !== 'simulated') return bad('dataKind is unsupported')
  const competition = singleString(query.competition, 'competition', 120)
  const team = singleString(query.team, 'team', 8)?.toUpperCase()
  if (team && !/^[A-Z0-9]+$/.test(team)) return bad('team is invalid')
  const format = singleString(query.format, 'format', 8)
  if (format && !['T20', 'ODI', 'Test'].includes(format)) return bad('format is unsupported')
  const q = singleString(query.q, 'q', 100)
  return { statuses, dataKind, competition, team, format, q, limit: parseLimit(query.limit, 50, 100) }
}

export function validateMatchKey(value: unknown): string {
  if (typeof value !== 'string') return bad('matchKey is invalid')
  const key = value.trim()
  if (!key || key.length > 200) return bad('matchKey is invalid')
  return key
}

export function validateScorecardQuery(query: Record<string, unknown>): number | undefined {
  for (const key of Object.keys(query)) if (key !== 'innings') bad(`Unknown query parameter: ${key}`)
  if (query.innings === undefined) return undefined
  if (typeof query.innings !== 'string' || !/^\d+$/.test(query.innings)) return bad('innings must be a positive integer')
  const number = Number(query.innings)
  if (!Number.isSafeInteger(number) || number < 1 || number > 32767) return bad('innings must be a positive integer')
  return number
}

export function validateBallsQuery(query: Record<string, unknown>): { since: number; limit: number } {
  for (const key of Object.keys(query)) if (!['since', 'limit'].includes(key)) bad(`Unknown query parameter: ${key}`)
  if (query.since === undefined) return { since: 0, limit: parseLimit(query.limit, 100, 500) }
  if (typeof query.since !== 'string' || !/^\d+$/.test(query.since)) return bad('since must be a nonnegative integer')
  const parsedSince = Number(query.since)
  if (!Number.isSafeInteger(parsedSince) || parsedSince < 0) return bad('since must be a nonnegative integer')
  return { since: parsedSince, limit: parseLimit(query.limit, 100, 500) }
}

export function validateCommentaryQuery(query: Record<string, unknown>): { cursor: string | undefined; limit: number } {
  for (const key of Object.keys(query)) if (!['cursor', 'limit'].includes(key)) bad(`Unknown query parameter: ${key}`)
  return {
    cursor: singleString(query.cursor, 'cursor', 512),
    limit: parseLimit(query.limit, 50, 100),
  }
}
