import { NextResponse } from 'next/server'
import { backendFetch, forwardResponse } from '@/lib/server/backend'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const query = new URL(request.url).search
  const upstream = await backendFetch(`/api/matches${query}`, { method: 'GET', signal: request.signal })
  return upstream.status === 502 ? NextResponse.json({ error: 'Backend service is unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } }) : forwardResponse(upstream)
}
