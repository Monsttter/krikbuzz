import type { ErrorRequestHandler } from 'express'
import { ApiError } from '../errors/api-error'

export const handleApiError: ErrorRequestHandler = (error, _request, response, _next) => {
  if (error instanceof ApiError) {
    response.status(error.status).json({ error: error.message })
    return
  }
  if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.too.large') {
    response.status(413).json({ error: 'Request body is too large' })
    return
  }
  if (error instanceof SyntaxError && error && typeof error === 'object' && 'status' in error && error.status === 400) {
    response.status(400).json({ error: 'Request body is invalid JSON' })
    return
  }
  response.status(500).json({ error: 'Internal server error' })
}
