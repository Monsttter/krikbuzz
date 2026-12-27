import type { Request, RequestHandler, Response } from 'express'
import { ApiError } from '../errors/api-error'
import type { ChatService } from '../services/chat.service'
import type { ChatSubmissionBody } from '../utils/chat-validation'
import { parseChatHistoryQuery, parseChatSubmission } from '../utils/chat-validation'
import { validateMatchKey } from '../utils/query-validation'

function asyncController(work: (request: Request, response: Response) => Promise<void>): RequestHandler {
  return (request, response, next) => { void work(request, response).catch(next) }
}

type ChatRequest = Request & { chatSubmission?: ChatSubmissionBody }

export function validateChatBody(): RequestHandler {
  return (request, _response, next) => {
    try { (request as ChatRequest).chatSubmission = parseChatSubmission(request.body); next() }
    catch (error) { next(error) }
  }
}

export function createChatController(service: ChatService): { history: RequestHandler; submit: RequestHandler } {
  const history = asyncController(async (request, response) => {
    const matchKey = validateMatchKey(request.params.matchKey)
    const query = parseChatHistoryQuery(request.query as Record<string, unknown>)
    response.status(200).json(await service.getHistory(matchKey, query))
  })

  const submit = asyncController(async (request, response) => {
    const user = request.authUser
    const input = (request as ChatRequest).chatSubmission
    if (!user || !input) throw new ApiError(401, 'Authentication required')
    const matchKey = validateMatchKey(request.params.matchKey)
    const result = await service.submit({ matchKey, userId: user.id, displayName: user.displayName, ...input })
    if (result.status === 'unavailable') {
      response.status(503).json({ error: 'Chat moderation is unavailable' })
    } else if (result.status === 'rejected') {
      response.status(422).json({ error: 'Message rejected by moderation', category: result.category })
    } else if (result.status === 'conflict') {
      response.status(409).json({ error: 'Idempotency key was already used for a different chat message' })
    } else {
      response.status(result.duplicate ? 200 : 201).json({ matchKey, message: result.message, duplicate: result.duplicate })
    }
  })

  return { history, submit }
}
