import type { Request, RequestHandler, Response } from 'express'
import { ApiError } from '../errors/api-error'
import { getCurrentPrediction, getLeaderboard, getPredictionHistory, isPredictionBucket, submitPrediction } from '../services/prediction.service'
import { validateMatchKey } from '../utils/query-validation'

function asyncController(work: (request: Request, response: Response) => Promise<void>): RequestHandler {
  return (request, response, next) => { void work(request, response).catch(next) }
}

function page(query: Record<string, unknown>): { limit: number; offset: number } {
  for (const key of Object.keys(query)) if (!['limit', 'offset'].includes(key)) throw new ApiError(400, `Unknown query parameter: ${key}`)
  const parse = (value: unknown, fallback: number, name: string, max: number) => {
    if (value === undefined) return fallback
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new ApiError(400, `${name} must be a nonnegative integer`)
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number < 0 || number > max) throw new ApiError(400, `${name} is out of range`)
    return number
  }
  const limit = parse(query.limit, 25, 'limit', 100)
  if (limit < 1) throw new ApiError(400, 'limit must be between 1 and 100')
  return { limit, offset: parse(query.offset, 0, 'offset', 10_000) }
}

function positiveBodyInteger(body: Record<string, unknown>, key: string): number {
  const value = body[key]
  if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > 32_767) {
    throw new ApiError(400, `${key} must be a positive integer`)
  }
  return Number(value)
}

export const currentPrediction = asyncController(async (request, response) => {
  response.status(200).json(await getCurrentPrediction(
    validateMatchKey(request.params.matchKey), request.authUser?.id,
  ))
})

export const createPrediction = asyncController(async (request, response) => {
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) throw new ApiError(400, 'Request body must be an object')
  const body = request.body as Record<string, unknown>
  for (const key of Object.keys(body)) if (!['innings', 'over', 'bucket'].includes(key)) throw new ApiError(400, `Unknown field: ${key}`)
  const innings = positiveBodyInteger(body, 'innings')
  const over = positiveBodyInteger(body, 'over')
  if (!isPredictionBucket(body.bucket)) throw new ApiError(400, 'bucket must be one of: 0-5, 6-10, 11+')
  if (!request.authUser) throw new ApiError(401, 'Authentication required')
  const result = await submitPrediction({
    matchKey: validateMatchKey(request.params.matchKey), userId: request.authUser.id,
    innings, over, bucket: body.bucket,
  })
  response.status(201).json(result)
})

export const myPredictionHistory = asyncController(async (request, response) => {
  if (!request.authUser) throw new ApiError(401, 'Authentication required')
  response.status(200).json(await getPredictionHistory({ userId: request.authUser.id, ...page(request.query as Record<string, unknown>) }))
})

export const globalLeaderboard = asyncController(async (request, response) => {
  response.status(200).json(await getLeaderboard(page(request.query as Record<string, unknown>)))
})

export const matchLeaderboard = asyncController(async (request, response) => {
  response.status(200).json(await getLeaderboard({ matchKey: validateMatchKey(request.params.matchKey), ...page(request.query as Record<string, unknown>) }))
})
