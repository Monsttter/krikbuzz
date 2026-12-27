import { NextResponse } from 'next/server'

const SESSION_COOKIE = 'krikbuzz_session'

function backendOrigin(): string {
  const configured = process.env.KRIKBUZZ_BACKEND_URL?.trim() || 'http://localhost:4000'
  const url = new URL(configured)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('KRIKBUZZ_BACKEND_URL must be a safe HTTP(S) origin')
  }
  return url.origin
}

export async function backendFetch(path: string, init: RequestInit = {}, token?: string | null): Promise<Response> {
  try {
    const headers = new Headers(init.headers)
    headers.set('Accept', 'application/json')
    if (token) headers.set('Authorization', `Bearer ${token}`)
    return await fetch(new URL(path.replace(/^\//, ''), `${backendOrigin()}/`), {
      ...init, headers, cache: 'no-store',
    })
  } catch {
    return NextResponse.json({ error: 'Backend service is unavailable' }, { status: 502 })
  }
}

export function sessionCookieName(): string { return SESSION_COOKIE }

export function forwardResponse(response: Response): Response {
  const headers = new Headers()
  const contentType = response.headers.get('content-type')
  const retryAfter = response.headers.get('retry-after')
  if (contentType) headers.set('content-type', contentType)
  if (retryAfter) headers.set('retry-after', retryAfter)
  headers.set('cache-control', 'no-store')
  return new Response(response.body, { status: response.status, headers })
}
