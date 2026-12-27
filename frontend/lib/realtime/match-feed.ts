import type { ChatMessageDto, CommentaryDto, MatchBallDto } from '../api/types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDeliveryPosition(value: unknown): boolean {
  if (!isRecord(value) || !Number.isSafeInteger(value.inningsNumber) || (value.inningsNumber as number) < 1 ||
      !Number.isSafeInteger(value.attempt) || (value.attempt as number) < 1 || typeof value.notation !== 'string' ||
      !/^[1-9]\d*\.[1-9]\d*$/.test(value.notation)) return false
  return Number(value.notation.split('.')[1]) === value.attempt &&
    (value.batter === null || typeof value.batter === 'string') && (value.bowler === null || typeof value.bowler === 'string')
}

function nextReconnectDelay(current: number): number { return Math.min(Math.max(1_000, current * 2), 15_000) }

export type MatchFeedEvent =
  | { type: 'state'; state: 'connecting' | 'live' | 'reconnecting' | 'disconnected' | 'offline' }
  | { type: 'ball'; matchId: string; sequence: number; ball: MatchBallDto }
  | { type: 'chat'; matchId: string; message: ChatMessageDto }
  | { type: 'commentary'; matchId: string; item: CommentaryDto }

type Listener = (event: MatchFeedEvent) => void
interface Entry {
  matchId: string
  lastSequence: number
  connectionState: 'connecting' | 'live' | 'reconnecting' | 'disconnected' | 'offline'
  listeners: Set<Listener>
  socket: WebSocket | null
  reconnectTimer: ReturnType<typeof setTimeout> | null
  readyTimer: ReturnType<typeof setTimeout> | null
  cleanupTimer: ReturnType<typeof setTimeout> | null
  backoff: number
  generation: number
  everConnected: boolean
}

const entries = new Map<string, Entry>()
const READY_TIMEOUT_MS = 20_000
let lifecycleListenersAttached = false

function browserReportsOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

function clearReadyTimer(entry: Entry): void {
  if (entry.readyTimer) clearTimeout(entry.readyTimer)
  entry.readyTimer = null
}

function scheduleReconnect(entry: Entry): void {
  if (entry.listeners.size === 0 || browserReportsOffline() || entry.reconnectTimer) return
  emit(entry, { type: 'state', state: 'reconnecting' })
  entry.reconnectTimer = setTimeout(() => {
    entry.backoff = nextReconnectDelay(entry.backoff)
    entry.reconnectTimer = null
    connect(entry)
  }, entry.backoff)
}

function suspendForOffline(entry: Entry): void {
  if (entry.connectionState === 'offline' && !entry.socket && !entry.reconnectTimer) return
  if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer)
  entry.reconnectTimer = null
  clearReadyTimer(entry)
  entry.generation++
  const socket = entry.socket
  entry.socket = null
  emit(entry, { type: 'state', state: 'offline' })
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close()
}

function handleBrowserOffline(): void {
  for (const entry of entries.values()) if (entry.listeners.size > 0) suspendForOffline(entry)
}

function handleBrowserOnline(): void {
  if (browserReportsOffline()) return
  for (const entry of entries.values()) {
    if (entry.listeners.size === 0 || entry.connectionState !== 'offline') continue
    entry.backoff = 1_000
    emit(entry, { type: 'state', state: 'reconnecting' })
    connect(entry)
  }
}

function attachBrowserLifecycle(): void {
  if (lifecycleListenersAttached || typeof window === 'undefined') return
  window.addEventListener('offline', handleBrowserOffline)
  window.addEventListener('online', handleBrowserOnline)
  lifecycleListenersAttached = true
}

function detachBrowserLifecycleIfIdle(): void {
  if (!lifecycleListenersAttached || entries.size > 0 || typeof window === 'undefined') return
  window.removeEventListener('offline', handleBrowserOffline)
  window.removeEventListener('online', handleBrowserOnline)
  lifecycleListenersAttached = false
}

function configuredWebSocketUrl(matchKey: string, sequence: number): string {
  const configured = process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN
  const url = configured ? new URL(configured) : new URL(`${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.hostname}:4000`)
  if (url.protocol === 'https:') url.protocol = 'wss:'
  if (url.protocol === 'http:') url.protocol = 'ws:'
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error('WebSocket origin must use ws, wss, http or https')
  url.pathname = '/ws'
  url.search = new URLSearchParams({ matchId: matchKey, since: String(sequence) }).toString()
  return url.toString()
}

function emit(entry: Entry, event: MatchFeedEvent): void {
  if (event.type === 'state') entry.connectionState = event.state
  for (const listener of [...entry.listeners]) listener(event)
}

function parseBallMessage(value: unknown, matchId: string): { sequence: number; ball: MatchBallDto } | null {
  if (!isRecord(value) || value.type !== 'ball' || value.matchId !== matchId ||
      !Number.isSafeInteger(value.seq) || (value.seq as number) < 1 || !isRecord(value.ball)) return null
  const source = value.ball
  const score = value.score
  if (!Number.isSafeInteger(source.inningsNumber) || !Number.isSafeInteger(source.overNumber) || !Number.isSafeInteger(source.deliveryInOver) ||
      !Number.isSafeInteger(source.batterRuns) || !Number.isSafeInteger(source.extraRuns) || typeof source.isLegalDelivery !== 'boolean' ||
      typeof source.occurredAt !== 'string' || (source.extraType !== null && typeof source.extraType !== 'string') ||
      (source.wicketType !== null && typeof source.wicketType !== 'string')) return null
  const validPlayer = (player: unknown) => player === null || (isRecord(player) && typeof player.name === 'string')
  if (!validPlayer(source.batter) || !validPlayer(source.bowler) || !validPlayer(source.dismissedPlayer)) return null
  if (score !== null && (!isRecord(score) || !Number.isSafeInteger(score.runs) || !Number.isSafeInteger(score.wickets) ||
      !Number.isSafeInteger(score.legalBalls) || typeof score.overs !== 'string' || !isRecord(score.extras))) return null
  const scoreAfterDelivery = score === null ? null : {
    runs: score.runs as number,
    wickets: score.wickets as number,
    legalBalls: score.legalBalls as number,
    extras: score.extras as { wides: number | null; noBalls: number | null; byes: number | null; legByes: number | null },
  }
  return {
    sequence: value.seq as number,
    ball: { ...source, sequence: value.seq as number, scoreAfterDelivery } as MatchBallDto,
  }
}

function closeEntry(entry: Entry): void {
  entry.generation++
  if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer)
  clearReadyTimer(entry)
  if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer)
  entry.reconnectTimer = null
  entry.cleanupTimer = null
  const socket = entry.socket
  entry.socket = null
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close()
}

function connect(entry: Entry): void {
  if (entry.listeners.size === 0 || entry.socket || browserReportsOffline()) return
  const generation = ++entry.generation
  let socket: WebSocket
  try {
    socket = new WebSocket(configuredWebSocketUrl(entry.matchId, entry.lastSequence))
  } catch {
    scheduleReconnect(entry)
    return
  }
  entry.socket = socket
  emit(entry, { type: 'state', state: entry.everConnected || entry.connectionState === 'reconnecting' ? 'reconnecting' : 'connecting' })
  entry.readyTimer = setTimeout(() => {
    if (entry.generation !== generation || entry.socket !== socket || entry.connectionState === 'live') return
    entry.socket = null
    entry.generation++
    clearReadyTimer(entry)
    if (socket.readyState < WebSocket.CLOSING) socket.close()
    scheduleReconnect(entry)
  }, READY_TIMEOUT_MS)
  socket.onmessage = (event) => {
    if (entry.generation !== generation || entry.socket !== socket) return
    let message: unknown
    try { message = JSON.parse(String(event.data)) } catch { socket.close(); return }
    if (!isRecord(message)) { socket.close(); return }
    if (message.type === 'error') { socket.close(); return }
    if (message.matchId !== entry.matchId) return
    if (message.type === 'chat_message') {
      const chat = message.message
      if (!isRecord(chat) || typeof chat.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(chat.id) ||
          typeof chat.sequence !== 'string' || !/^[1-9]\d{0,18}$/.test(chat.sequence) || BigInt(chat.sequence) > BigInt('9223372036854775807') ||
          typeof chat.text !== 'string' || chat.text.length > 280 || !isRecord(chat.author) || typeof chat.author.displayName !== 'string' ||
          typeof chat.createdAt !== 'string' || !Number.isFinite(Date.parse(chat.createdAt))) { socket.close(); return }
      emit(entry, { type: 'chat', matchId: entry.matchId, message: chat as unknown as ChatMessageDto })
      return
    }
    if (message.type === 'commentary') {
      const item = message.item
      if (!isRecord(item) || typeof item.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.id) ||
          typeof item.text !== 'string' || item.text.length > 280 || typeof item.aiGenerated !== 'boolean' ||
          !['ai', 'ai_assisted_template', 'deterministic', 'manual'].includes(String(item.source)) ||
          item.aiGenerated !== (item.source === 'ai' || item.source === 'ai_assisted_template') ||
          !['delivery', 'innings_break', 'match_event', 'general'].includes(String(item.entryType)) ||
          typeof item.occurredAt !== 'string' || !Number.isFinite(Date.parse(item.occurredAt)) ||
          (item.deliverySequence !== null && (!Number.isSafeInteger(item.deliverySequence) || (item.deliverySequence as number) < 1))) { socket.close(); return }
      if (item.delivery !== null && !isDeliveryPosition(item.delivery)) { socket.close(); return }
      emit(entry, { type: 'commentary', matchId: entry.matchId, item: item as unknown as CommentaryDto })
      return
    }
    if (message.type === 'subscribed') {
      if (message.since !== entry.lastSequence || !Number.isSafeInteger(message.replayThrough) || (message.replayThrough as number) < entry.lastSequence) socket.close()
      return
    }
    if (message.type === 'replay_complete') {
      if (!Number.isSafeInteger(message.throughSequence) || !Number.isSafeInteger(message.lastSentSequence) ||
          entry.lastSequence < (message.throughSequence as number) || (message.lastSentSequence as number) < (message.throughSequence as number)) { socket.close(); return }
      entry.backoff = 1_000
      entry.everConnected = true
      clearReadyTimer(entry)
      emit(entry, { type: 'state', state: 'live' })
      return
    }
    const parsed = parseBallMessage(message, entry.matchId)
    if (!parsed) { socket.close(); return }
    if (parsed.sequence <= entry.lastSequence) return
    if (parsed.sequence !== entry.lastSequence + 1) { socket.close(); return }
    entry.lastSequence = parsed.sequence
    emit(entry, { type: 'ball', matchId: entry.matchId, sequence: parsed.sequence, ball: parsed.ball })
  }
  socket.onclose = () => {
    if (entry.generation !== generation || entry.socket !== socket) return
    entry.socket = null
    clearReadyTimer(entry)
    if (entry.listeners.size === 0) return
    scheduleReconnect(entry)
  }
  socket.onerror = () => socket.close()
}

export function subscribeMatchFeed(matchId: string, since: number, listener: Listener): () => void {
  let entry = entries.get(matchId)
  const isNewEntry = !entry
  if (!entry) {
    entry = { matchId, lastSequence: since, connectionState: 'connecting', listeners: new Set(), socket: null, reconnectTimer: null, readyTimer: null, cleanupTimer: null, backoff: 1_000, generation: 0, everConnected: false }
    entries.set(matchId, entry)
  }
  if (entry.cleanupTimer) { clearTimeout(entry.cleanupTimer); entry.cleanupTimer = null }
  entry.listeners.add(listener)
  if (!isNewEntry) listener({ type: 'state', state: entry.connectionState })
  attachBrowserLifecycle()
  if (browserReportsOffline()) emit(entry, { type: 'state', state: 'offline' })
  else connect(entry)
  return () => {
    entry?.listeners.delete(listener)
    if (!entry || entry.listeners.size > 0) return
    // Deferring teardown by a task lets React Strict Mode's immediate effect remount reuse the socket.
    entry.cleanupTimer = setTimeout(() => {
      if (entry.listeners.size !== 0) return
      closeEntry(entry)
      entries.delete(matchId)
      detachBrowserLifecycleIfIdle()
    }, 0)
  }
}
