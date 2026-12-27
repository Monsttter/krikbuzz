import type { Request, RequestHandler, Response } from 'express'
import { ApiError } from '../errors/api-error'
import { getBalls, getCommentary, getMatch, getScorecard, getStats, getSimulatorMatchStatus, listMatches as queryMatches } from '../repositories/match.repository'
import { parseCommentaryCursor } from '../utils/match-mapping'
import { simulator } from '../simulator/simulator.service'
import {
  validateBallsQuery,
  validateCommentaryQuery,
  validateMatchKey,
  validateMatchListQuery,
  validateScorecardQuery,
} from '../utils/query-validation'

function asyncController(work: (request: Request, response: Response) => Promise<void>): RequestHandler {
  return (request, response, next) => {
    void work(request, response).catch(next)
  }
}

export const listMatches = asyncController(async (request, response) => {
  const filters = validateMatchListQuery(request.query as Record<string, unknown>)
  response.status(200).json({ matches: await queryMatches(filters) })
})

export const matchDetails = asyncController(async (request, response) => {
  response.status(200).json(await getMatch(validateMatchKey(request.params.matchKey)))
})

export const scorecard = asyncController(async (request, response) => {
  const key = validateMatchKey(request.params.matchKey)
  const innings = validateScorecardQuery(request.query as Record<string, unknown>)
  response.status(200).json(await getScorecard(key, innings))
})

export const balls = asyncController(async (request, response) => {
  const key = validateMatchKey(request.params.matchKey)
  const { since, limit } = validateBallsQuery(request.query as Record<string, unknown>)
  response.status(200).json(await getBalls(key, since, limit))
})

export const commentary = asyncController(async (request, response) => {
  const key = validateMatchKey(request.params.matchKey)
  const { cursor: encodedCursor, limit } = validateCommentaryQuery(request.query as Record<string, unknown>)
  const cursor = encodedCursor ? parseCommentaryCursor(encodedCursor) : null
  if (encodedCursor && !cursor) throw new ApiError(400, 'cursor is invalid')
  response.status(200).json(await getCommentary(key, cursor, limit))
})

export const stats = asyncController(async (request, response) => {
  response.status(200).json(await getStats(validateMatchKey(request.params.matchKey)))
})

export const simulatorStatus = asyncController(async (_request, response) => {
  const persisted = await getSimulatorMatchStatus()
  response.status(200).json({ enabled: simulator.status !== 'disabled', serviceStatus: simulator.status, ...persisted })
})
