export type UpgradeValidation =
  | { ok: true; matchId: string; since: number }
  | { ok: false; status: 400 | 403 | 404; code: string; message: string }

export function validateUpgradeTarget(target: string | undefined): UpgradeValidation {
  if (!target) return { ok: false, status: 400, code: 'invalid_request', message: 'Invalid subscription request' }
  if (!target.startsWith('/') || target.startsWith('//')) {
    return { ok: false, status: 400, code: 'invalid_request', message: 'Invalid subscription request' }
  }
  let url: URL
  try { url = new URL(target, 'http://localhost') } catch {
    return { ok: false, status: 400, code: 'invalid_request', message: 'Invalid subscription request' }
  }
  if (url.pathname !== '/ws') return { ok: false, status: 404, code: 'not_found', message: 'WebSocket endpoint not found' }

  const allowed = new Set(['matchId', 'since'])
  const values = new Map<string, string[]>()
  for (const [key, value] of url.searchParams) {
    if (!allowed.has(key)) return { ok: false, status: 400, code: 'invalid_query', message: 'Unsupported query parameter' }
    const existing = values.get(key) ?? []
    existing.push(value)
    values.set(key, existing)
  }
  const matchValues = values.get('matchId') ?? []
  const sinceValues = values.get('since') ?? []
  if (matchValues.length !== 1 || sinceValues.length > 1) {
    return { ok: false, status: 400, code: 'invalid_query', message: 'Duplicate or missing query parameter' }
  }
  const matchId = matchValues[0].trim()
  if (!matchId || matchId.length > 200 || /[\u0000-\u001f\u007f]/.test(matchId)) {
    return { ok: false, status: 400, code: 'invalid_match_id', message: 'Invalid match identifier' }
  }
  const sinceText = sinceValues[0] ?? '0'
  if (!/^(0|[1-9]\d*)$/.test(sinceText)) {
    return { ok: false, status: 400, code: 'invalid_cursor', message: 'Sequence cursor must be a nonnegative safe integer' }
  }
  const since = Number(sinceText)
  if (!Number.isSafeInteger(since)) {
    return { ok: false, status: 400, code: 'invalid_cursor', message: 'Sequence cursor must be a nonnegative safe integer' }
  }
  return { ok: true, matchId, since }
}
