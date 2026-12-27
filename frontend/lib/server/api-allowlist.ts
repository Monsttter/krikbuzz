import type { PredictionBucket, SubmitPredictionRequest } from '../api/types'

export interface AllowedBackendRoute {
  path: string
  auth: 'none' | 'optional' | 'required'
  method: 'GET' | 'POST'
}

export function backendPathForRequest(route: AllowedBackendRoute, search = ''): string {
  return route.method === 'GET' ? `${route.path}${search}` : route.path
}

const MATCH_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
const BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+']

export function allowBackendRoute(method: string, segments: readonly string[]): AllowedBackendRoute | null {
  const normalized = method.toUpperCase()
  if (normalized !== 'GET' && normalized !== 'POST') return null
  const routePath = segments.map(encodeURIComponent).join('/')
  if (normalized === 'GET' && routePath === 'health') return { path: '/api/health', auth: 'none', method: 'GET' }
  if (normalized === 'GET' && routePath === 'matches') return { path: '/api/matches', auth: 'none', method: 'GET' }
  if (normalized === 'GET' && routePath === 'matches/simulator/status') return { path: '/api/matches/simulator/status', auth: 'none', method: 'GET' }
  if (normalized === 'GET' && routePath === 'leaderboard') return { path: '/api/leaderboard', auth: 'none', method: 'GET' }
  if (normalized === 'GET' && routePath === 'predictions/me') return { path: '/api/predictions/me', auth: 'required', method: 'GET' }

  if (segments[0] !== 'matches' || !segments[1] || !MATCH_KEY.test(segments[1])) return null
  const key = encodeURIComponent(segments[1])
  const suffix = segments.slice(2).join('/')
  if (normalized === 'GET' && suffix === '') return { path: `/api/matches/${key}`, auth: 'none', method: 'GET' }
  if (normalized === 'GET' && ['scorecard', 'balls', 'commentary', 'stats'].includes(suffix)) {
    return { path: `/api/matches/${key}/${suffix}`, auth: 'none', method: 'GET' }
  }
  if (suffix === 'chat' && (normalized === 'GET' || normalized === 'POST')) {
    return { path: `/api/matches/${key}/chat`, auth: normalized === 'POST' ? 'required' : 'none', method: normalized }
  }
  if (normalized === 'GET' && suffix === 'leaderboard') return { path: `/api/matches/${key}/leaderboard`, auth: 'none', method: 'GET' }
  if (normalized === 'GET' && suffix === 'predictions/current') return { path: `/api/matches/${key}/predictions/current`, auth: 'optional', method: 'GET' }
  if (normalized === 'POST' && suffix === 'predictions') return { path: `/api/matches/${key}/predictions`, auth: 'required', method: 'POST' }
  if (normalized === 'POST' && suffix === 'ask') return { path: `/api/matches/${key}/ask`, auth: 'required', method: 'POST' }
  return null
}

export function isTrustedSameOriginMutation(request: Pick<Request, 'url' | 'headers'>): boolean {
  const origin = request.headers.get('origin')
  if (!origin) return false
  try {
    if (new URL(origin).origin !== new URL(request.url).origin) return false
  } catch { return false }
  const fetchSite = request.headers.get('sec-fetch-site')
  return fetchSite === null || fetchSite === 'same-origin'
}

export function parsePredictionSubmission(value: unknown): SubmitPredictionRequest | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const body = value as Record<string, unknown>
  if (Object.keys(body).length !== 3 || !Object.keys(body).every((key) => ['innings', 'over', 'bucket'].includes(key)) ||
      !Number.isSafeInteger(body.innings) || Number(body.innings) < 1 || Number(body.innings) > 32_767 ||
      !Number.isSafeInteger(body.over) || Number(body.over) < 1 || Number(body.over) > 32_767 ||
      typeof body.bucket !== 'string' || !BUCKETS.includes(body.bucket as PredictionBucket)) return null
  return { innings: Number(body.innings), over: Number(body.over), bucket: body.bucket as PredictionBucket }
}

export function parseChatSubmission(value: unknown): { idempotencyKey: string; text: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const body = value as Record<string, unknown>
  if (Object.keys(body).length !== 2 || !Object.hasOwn(body, 'idempotencyKey') || !Object.hasOwn(body, 'text') ||
      typeof body.idempotencyKey !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.idempotencyKey) ||
      typeof body.text !== 'string' || [...body.text].length < 1 || [...body.text].length > 280) return null
  return { idempotencyKey: body.idempotencyKey, text: body.text }
}

export function parseAskSubmission(value: unknown): { question: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const body = value as Record<string, unknown>
  if (Object.keys(body).length !== 1 || typeof body.question !== 'string') return null
  const question = body.question.normalize('NFC').trim()
  return [...question].length >= 1 && [...question].length <= 160 && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(question) ? { question } : null
}

export function parseChatHistorySearch(search: string): string | null {
  const params = new URLSearchParams(search)
  const allowed = new Set(['limit', 'after', 'before'])
  for (const key of params.keys()) if (!allowed.has(key)) return null
  if (params.getAll('limit').length > 1 || params.getAll('after').length > 1 || params.getAll('before').length > 1 ||
      (params.has('after') && params.has('before'))) return null
  const limit = params.get('limit')
  const after = params.get('after')
  const before = params.get('before')
  if (limit !== null && (!/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 100)) return null
  if ([after, before].some((cursor) => cursor !== null && (!/^[1-9]\d{0,18}$/.test(cursor) || BigInt(cursor) > BigInt('9223372036854775807')))) return null
  const clean = new URLSearchParams()
  if (limit) clean.set('limit', limit)
  if (after) clean.set('after', after)
  if (before) clean.set('before', before)
  const value = clean.toString()
  return value ? `?${value}` : ''
}
