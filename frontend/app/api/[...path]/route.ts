import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { backendFetch, forwardResponse, sessionCookieName } from '@/lib/server/backend'
import { allowBackendRoute, backendPathForRequest, isTrustedSameOriginMutation, parseAskSubmission, parseChatHistorySearch, parseChatSubmission, parsePredictionSubmission } from '@/lib/server/api-allowlist'

export const dynamic = 'force-dynamic'
const MAX_BODY_BYTES = 16 * 1024

function errorResponse(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } })
}

async function readJson(request: Request): Promise<{ value: unknown } | { error: NextResponse }> {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (contentType !== 'application/json') return { error: errorResponse('Content-Type must be application/json', 415) }
  const declared = request.headers.get('content-length')
  if (declared && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) return { error: errorResponse('Request body is too large', 413) }
  const reader = request.body?.getReader()
  if (!reader) return { error: errorResponse('Request body is required', 400) }
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BODY_BYTES) {
        await reader.cancel()
        return { error: errorResponse('Request body is too large', 413) }
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return { value: JSON.parse(text) as unknown }
  } catch {
    return { error: errorResponse('Request body is invalid JSON', 400) }
  } finally { reader.releaseLock() }
}

async function forward(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params
  const route = allowBackendRoute(request.method, path)
  if (!route) return errorResponse('Not found', 404)
  if (route.method === 'POST' && !isTrustedSameOriginMutation(request)) return errorResponse('Cross-origin mutation rejected', 403)

  let body: string | undefined
  if (route.method === 'POST') {
    if (new URL(request.url).search) return errorResponse('Query parameters are not supported for submissions', 400)
    const parsed = await readJson(request)
    if ('error' in parsed) return parsed.error
    const valid = route.path.endsWith('/chat') ? parseChatSubmission(parsed.value) : route.path.endsWith('/ask') ? parseAskSubmission(parsed.value) : parsePredictionSubmission(parsed.value)
    if (!valid) return errorResponse(route.path.endsWith('/chat') ? 'Chat body must contain an idempotencyKey and a message of 1–280 characters' : route.path.endsWith('/ask') ? 'Ask body must contain one question of 1–160 characters' : 'Prediction body must contain innings, over, and a supported bucket', 400)
    body = JSON.stringify(valid)
  }

  let search = new URL(request.url).search
  if (route.method === 'GET' && route.path.endsWith('/chat')) {
    const validated = parseChatHistorySearch(search)
    if (validated === null) return errorResponse('Invalid chat history pagination', 400)
    search = validated
  }

  const token = route.auth === 'none' ? null : (await cookies()).get(sessionCookieName())?.value ?? null
  const upstream = await backendFetch(backendPathForRequest(route, search), {
    method: route.method,
    ...(body === undefined ? {} : { body, headers: { 'Content-Type': 'application/json' } }),
    signal: request.signal,
  }, token)
  if (upstream.status === 401 && token) {
    const response = new NextResponse(upstream.body, { status: 401, headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' } })
    response.cookies.set(sessionCookieName(), '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 })
    return response
  }
  return forwardResponse(upstream)
}

export const GET = forward
export const POST = forward
