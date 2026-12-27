export interface WebSocketConfig {
  allowedOrigins: string[]
  heartbeatIntervalMs: number
  maxConnections: number
  maxRoomConnections: number
  replayPageSize: number
  maxPayloadBytes: number
  maxBufferedBytes: number
  reconcileIntervalMs: number
}

function boundedInteger(value: string | undefined, fallback: number, name: string, minimum: number, maximum: number): number {
  if (value === undefined || value === '') return fallback
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a positive integer`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${name} must be between ${minimum} and ${maximum}`)
  }
  return parsed
}

export function loadWebSocketConfig(env: NodeJS.ProcessEnv = process.env): WebSocketConfig {
  const origins = (env.WS_ALLOWED_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000')
    .split(',').map((origin) => origin.trim()).filter(Boolean)
  for (const origin of origins) {
    let parsed: URL
    try { parsed = new URL(origin) } catch { throw new Error('WS_ALLOWED_ORIGINS contains an invalid origin') }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
      throw new Error('WS_ALLOWED_ORIGINS values must be exact HTTP origins')
    }
  }
  return {
    allowedOrigins: origins,
    heartbeatIntervalMs: boundedInteger(env.WS_HEARTBEAT_INTERVAL_MS, 30_000, 'WS_HEARTBEAT_INTERVAL_MS', 1_000, 300_000),
    maxConnections: boundedInteger(env.WS_MAX_CONNECTIONS, 500, 'WS_MAX_CONNECTIONS', 1, 10_000),
    maxRoomConnections: boundedInteger(env.WS_MAX_ROOM_CONNECTIONS, 100, 'WS_MAX_ROOM_CONNECTIONS', 1, 2_000),
    replayPageSize: boundedInteger(env.WS_REPLAY_PAGE_SIZE, 100, 'WS_REPLAY_PAGE_SIZE', 1, 500),
    maxPayloadBytes: boundedInteger(env.WS_MAX_PAYLOAD_BYTES, 1_024, 'WS_MAX_PAYLOAD_BYTES', 128, 16_384),
    maxBufferedBytes: boundedInteger(env.WS_MAX_BUFFERED_BYTES, 262_144, 'WS_MAX_BUFFERED_BYTES', 1_024, 4_194_304),
    reconcileIntervalMs: boundedInteger(env.WS_RECONCILE_INTERVAL_MS, 5_000, 'WS_RECONCILE_INTERVAL_MS', 0, 60_000),
  }
}

export function isAllowedOrigin(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (origin === undefined) return true
  try {
    const parsed = new URL(origin)
    return parsed.origin === origin && allowedOrigins.includes(parsed.origin)
  } catch {
    return false
  }
}

export function isSlowConsumer(bufferedBytes: number, nextPayloadBytes: number, maximumBytes: number): boolean {
  return bufferedBytes + nextPayloadBytes > maximumBytes
}
