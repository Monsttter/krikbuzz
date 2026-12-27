import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { backendFetch, forwardResponse, sessionCookieName } from '@/lib/server/backend'
import { parseSessionUser } from '@/lib/auth/public-user'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
  const { action } = await context.params
  if (action === 'logout') {
    const response = NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
    response.cookies.set(sessionCookieName(), '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 })
    return response
  }
  if (action !== 'login' && action !== 'signup') return NextResponse.json({ error: 'Not found' }, { status: 404 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request body' }, { status: 400 }) }
  const upstream = await backendFetch(`/api/auth/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: request.signal,
  })
  let payload: unknown
  try { payload = await upstream.json() } catch { return NextResponse.json({ error: 'Backend returned invalid JSON' }, { status: 502 }) }
  if (!upstream.ok || !payload || typeof payload !== 'object' || !('accessToken' in payload) || !('user' in payload) || !('expiresIn' in payload)) {
    const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' ? payload.error : 'Authentication request failed'
    const response = NextResponse.json({ error: message }, { status: upstream.ok ? 502 : upstream.status, headers: { 'Cache-Control': 'no-store' } })
    const retry = upstream.headers.get('retry-after')
    if (retry) response.headers.set('retry-after', retry)
    return response
  }
  const token = String(payload.accessToken)
  const expiresIn = Number(payload.expiresIn)
  if (!token || !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 86_400) {
    return NextResponse.json({ error: 'Backend returned an unsupported authentication response' }, { status: 502 })
  }
  const response = NextResponse.json({ user: payload.user, expiresIn }, { status: upstream.status, headers: { 'Cache-Control': 'no-store' } })
  response.cookies.set(sessionCookieName(), token, {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: expiresIn,
  })
  return response
}

export async function GET(_request: Request, context: { params: Promise<{ action: string }> }) {
  const { action } = await context.params
  if (action !== 'me') return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const cookieStore = await cookies()
  const token = cookieStore.get(sessionCookieName())?.value
  if (!token) return NextResponse.json({ user: null }, { status: 200, headers: { 'Cache-Control': 'no-store' } })
  const upstream = await backendFetch('/api/auth/me', {}, token)
  if (upstream.status === 401) {
    const response = NextResponse.json({ user: null }, { status: 200, headers: { 'Cache-Control': 'no-store' } })
    response.cookies.set(sessionCookieName(), '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 })
    return response
  }
  if (!upstream.ok) return forwardResponse(upstream)
  try {
    const user = parseSessionUser(await upstream.json())
    return NextResponse.json({ user }, { status: 200, headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: 'Authentication service returned an invalid session response' }, { status: 502, headers: { 'Cache-Control': 'no-store' } })
  }
}
