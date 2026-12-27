import type { RequestHandler } from 'express'
import { ApiError } from '../errors/api-error'
import { getAskMatchContext } from '../repositories/match.repository'
import { sharedOllamaInference } from '../services/ai-runtime'
import { createAskMatchService } from '../services/ask-match.service'
import { validateMatchKey } from '../utils/query-validation'
import { validateAskQuestion } from '../utils/ask-validation'

const service = createAskMatchService({ repository: { getAskMatchContext }, provider: sharedOllamaInference })
export const askMatch: RequestHandler = (request, response, next) => {
  const body = request.body as unknown
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || typeof (body as Record<string, unknown>).question !== 'string') { next(new ApiError(400, 'Body must contain one question string')); return }
  let question: string
  try { question = validateAskQuestion((body as { question: string }).question) }
  catch (error) { next(error); return }
  void service.ask(validateMatchKey(request.params.matchKey), question).then((answer) => response.status(200).json(answer)).catch(next)
}
