import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { committedDeliveryBus, type CommittedDeliveryBus, type CommittedDeliveryNotice } from '../realtime/committed-delivery-bus'
import { committedChatBus, type CommittedChatBus, type CommittedChatNotice } from '../realtime/committed-chat-bus'
import { committedCommentaryBus, type CommittedCommentaryBus, type CommittedCommentaryNotice } from '../realtime/committed-commentary-bus'
import type { MatchBallDto } from '../types/match-api'
import { loadWebSocketConfig, isAllowedOrigin, isSlowConsumer, type WebSocketConfig } from './config'
import { OrderedReplayDispatcher, ReplayDispatchError, type ReplaySource } from './ordered-replay-dispatcher'
import { makeBallMessage, serializeServerMessage, type ErrorMessage, type ServerMessage } from './protocol'
import { validateUpgradeTarget } from './validation'

interface Subscription {
  socket: WebSocket
  matchId: string
  dispatcher: OrderedReplayDispatcher
  room: MatchRoom
  closed: boolean
}

interface MatchRoom {
  matchId: string
  subscriptions: Set<Subscription>
  reconciliationTimer: NodeJS.Timeout | null
}

const REJECTION_REASON: Record<number, string> = {
  400: 'Bad Request',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
}

export class LiveMatchWebSocketServer {
  private readonly wsServer: WebSocketServer
  private readonly rooms = new Map<string, MatchRoom>()
  private readonly reservationsByMatch = new Map<string, number>()
  private readonly alive = new WeakMap<WebSocket, boolean>()
  private readonly unsubscribe: () => void
  private readonly unsubscribeChat: () => void
  private readonly unsubscribeCommentary: () => void
  private readonly heartbeatTimer: NodeJS.Timeout
  private pendingConnections = 0
  private isClosing = false

  constructor(
    private readonly httpServer: import('node:http').Server,
    private readonly source: ReplaySource,
    private readonly config: WebSocketConfig = loadWebSocketConfig(),
    bus: CommittedDeliveryBus = committedDeliveryBus,
    chatBus: CommittedChatBus = committedChatBus,
    commentaryBus: CommittedCommentaryBus = committedCommentaryBus,
  ) {
    this.wsServer = new WebSocketServer({ noServer: true, maxPayload: config.maxPayloadBytes })
    this.httpServer.on('upgrade', this.onUpgrade)
    this.unsubscribe = bus.subscribe((notice) => this.onCommittedDelivery(notice))
    this.unsubscribeChat = chatBus.subscribe((notice) => this.onCommittedChat(notice))
    this.unsubscribeCommentary = commentaryBus.subscribe((notice) => this.onCommittedCommentary(notice))
    this.heartbeatTimer = setInterval(() => this.heartbeat(), config.heartbeatIntervalMs)
    this.heartbeatTimer.unref()
  }

  get activeSubscriptionCount(): number {
    let count = 0
    for (const room of this.rooms.values()) count += room.subscriptions.size
    return count
  }

  get activeRoomCount(): number { return this.rooms.size }

  private readonly onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    void this.handleUpgrade(request, socket, head).catch(() => this.reject(socket, 500, 'Internal Server Error'))
  }

  private reject(socket: Duplex, status: number, message: string): void {
    if (socket.destroyed) return
    const safeReason = REJECTION_REASON[status] ?? 'Error'
    const body = `${message}\n`
    socket.write(
      `HTTP/1.1 ${status} ${safeReason}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    )
    socket.destroy()
  }

  private releaseReservation(matchId: string): void {
    this.pendingConnections = Math.max(0, this.pendingConnections - 1)
    const count = this.reservationsByMatch.get(matchId) ?? 0
    if (count <= 1) this.reservationsByMatch.delete(matchId)
    else this.reservationsByMatch.set(matchId, count - 1)
  }

  private async handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (this.isClosing) return this.reject(socket, 503, 'WebSocket service is shutting down')
    const parsed = validateUpgradeTarget(request.url)
    if (!parsed.ok) return this.reject(socket, parsed.status, parsed.message)
    if (!isAllowedOrigin(request.headers.origin, this.config.allowedOrigins)) return this.reject(socket, 403, 'Origin is not allowed')

    const roomSize = this.rooms.get(parsed.matchId)?.subscriptions.size ?? 0
    const pendingRoomSize = this.reservationsByMatch.get(parsed.matchId) ?? 0
    if (this.wsServer.clients.size + this.pendingConnections >= this.config.maxConnections ||
        roomSize + pendingRoomSize >= this.config.maxRoomConnections) {
      return this.reject(socket, 503, 'WebSocket capacity is full')
    }
    this.pendingConnections += 1
    this.reservationsByMatch.set(parsed.matchId, pendingRoomSize + 1)

    let reservationHeld = true
    const release = () => {
      if (!reservationHeld) return
      reservationHeld = false
      this.releaseReservation(parsed.matchId)
    }
    try {
      const boundary = await this.source.getReplayBoundary(parsed.matchId)
      if (parsed.since > boundary.lastSequence) {
        release()
        return this.reject(socket, 409, 'Sequence cursor is ahead of the match history')
      }
      if (socket.destroyed) return release()
      this.wsServer.handleUpgrade(request, socket, head, (webSocket) => {
        release()
        this.attachSubscription(webSocket, parsed.matchId, parsed.since)
      })
    } catch (error) {
      release()
      if (error && typeof error === 'object' && 'status' in error && error.status === 404) {
        return this.reject(socket, 404, 'Match not found')
      }
      this.reject(socket, 500, 'Subscription validation failed')
    }
  }

  private attachSubscription(socket: WebSocket, matchId: string, since: number): void {
    const room = this.getOrCreateRoom(matchId)
    const subscription = {} as Subscription
    const dispatcher = new OrderedReplayDispatcher(matchId, since, this.config.replayPageSize, this.source, {
      subscribed: (_id, cursor, replayThrough) => this.send(subscription, {
        type: 'subscribed', matchId, since: cursor, replayThrough,
      }),
      ball: (_id, delivery) => this.sendBall(subscription, delivery),
      replayComplete: (_id, throughSequence, lastSentSequence) => this.send(subscription, {
        type: 'replay_complete', matchId, throughSequence, lastSentSequence,
      }),
      failed: (error) => this.failSubscription(subscription, error),
    })
    Object.assign(subscription, { socket, matchId, dispatcher, room, closed: false })
    room.subscriptions.add(subscription)
    this.alive.set(socket, true)
    socket.on('pong', () => this.alive.set(socket, true))
    socket.on('message', () => {
      this.sendError(subscription, { type: 'error', code: 'unsupported_command', message: 'Client commands are not supported' })
      socket.close(1008, 'Unsupported client command')
    })
    socket.on('close', () => this.removeSubscription(subscription))
    socket.on('error', () => {
      this.removeSubscription(subscription)
      socket.terminate()
    })
    this.startReconciliation(room)
    void dispatcher.start().catch((error: unknown) => {
      if (error instanceof ReplayDispatchError) this.failSubscription(subscription, error)
      else this.failSubscription(subscription, new ReplayDispatchError('replay_unavailable', 'Match replay is temporarily unavailable'))
    })
  }

  private getOrCreateRoom(matchId: string): MatchRoom {
    let room = this.rooms.get(matchId)
    if (!room) {
      room = { matchId, subscriptions: new Set(), reconciliationTimer: null }
      this.rooms.set(matchId, room)
    }
    return room
  }

  private startReconciliation(room: MatchRoom): void {
    if (room.reconciliationTimer || this.config.reconcileIntervalMs === 0) return
    room.reconciliationTimer = setInterval(() => {
      for (const subscription of room.subscriptions) subscription.dispatcher.wake()
    }, this.config.reconcileIntervalMs)
    room.reconciliationTimer.unref()
  }

  private onCommittedDelivery(notice: CommittedDeliveryNotice): void {
    const room = this.rooms.get(notice.matchId)
    if (!room) return
    for (const subscription of room.subscriptions) subscription.dispatcher.wake()
  }

  private onCommittedChat(notice: CommittedChatNotice): void {
    const room = this.rooms.get(notice.matchKey)
    if (!room) return
    for (const subscription of room.subscriptions) {
      this.send(subscription, { type: 'chat_message', matchId: notice.matchKey, message: notice.message })
    }
  }

  private onCommittedCommentary(notice: CommittedCommentaryNotice): void {
    const item = notice.item
    if (!item || typeof item.id !== 'string' || item.text.length > 280 ||
        !['ai', 'ai_assisted_template', 'deterministic', 'manual'].includes(item.source) ||
        item.aiGenerated !== (item.source === 'ai' || item.source === 'ai_assisted_template') ||
        !['delivery', 'innings_break', 'match_event', 'general'].includes(item.entryType) ||
        !Number.isFinite(Date.parse(item.occurredAt))) return
    const room = this.rooms.get(notice.matchKey)
    if (!room) return
    for (const subscription of room.subscriptions) this.send(subscription, { type: 'commentary', matchId: notice.matchKey, item: notice.item })
  }

  private send(subscription: Subscription, message: ServerMessage): boolean {
    if (subscription.closed || subscription.socket.readyState !== WebSocket.OPEN) return false
    const payload = serializeServerMessage(message)
    if (isSlowConsumer(subscription.socket.bufferedAmount, Buffer.byteLength(payload), this.config.maxBufferedBytes)) {
      this.closeSlowConsumer(subscription)
      return false
    }
    try {
      subscription.socket.send(payload, (error) => {
        if (error) this.removeSubscription(subscription)
      })
      return true
    } catch {
      this.removeSubscription(subscription)
      return false
    }
  }

  private sendBall(subscription: Subscription, delivery: MatchBallDto): boolean {
    return this.send(subscription, makeBallMessage(subscription.matchId, delivery))
  }

  private sendError(subscription: Subscription, message: ErrorMessage): void {
    this.send(subscription, message)
  }

  private failSubscription(subscription: Subscription, error: ReplayDispatchError): void {
    if (subscription.closed) return
    const closeCode = error.code === 'slow_consumer' ? 1013 : error.code === 'cursor_ahead' ? 1008 : 1011
    this.sendError(subscription, {
      type: 'error',
      code: error.code,
      message: error.message,
    })
    subscription.socket.close(closeCode, error.code === 'slow_consumer' ? 'Slow consumer; reconnect from last processed sequence' : 'Subscription ended')
    this.removeSubscription(subscription)
  }

  private closeSlowConsumer(subscription: Subscription): void {
    if (subscription.closed) return
    subscription.socket.close(1013, 'Slow consumer; reconnect from last processed sequence')
    this.removeSubscription(subscription)
  }

  private removeSubscription(subscription: Subscription): void {
    if (subscription.closed) return
    subscription.closed = true
    subscription.dispatcher.close()
    subscription.room.subscriptions.delete(subscription)
    if (subscription.room.subscriptions.size === 0) {
      if (subscription.room.reconciliationTimer) clearInterval(subscription.room.reconciliationTimer)
      subscription.room.reconciliationTimer = null
      this.rooms.delete(subscription.matchId)
    }
  }

  private heartbeat(): void {
    for (const socket of this.wsServer.clients) {
      if (!this.alive.get(socket)) {
        socket.terminate()
        continue
      }
      this.alive.set(socket, false)
      try { socket.ping() } catch { socket.terminate() }
    }
  }

  async close(): Promise<void> {
    if (this.isClosing) return
    this.isClosing = true
    clearInterval(this.heartbeatTimer)
    this.unsubscribe()
    this.unsubscribeChat()
    this.unsubscribeCommentary()
    this.httpServer.off('upgrade', this.onUpgrade)
    for (const room of this.rooms.values()) {
      if (room.reconciliationTimer) clearInterval(room.reconciliationTimer)
      for (const subscription of room.subscriptions) {
        subscription.dispatcher.close()
        subscription.closed = true
      }
    }
    this.rooms.clear()
    for (const socket of this.wsServer.clients) socket.close(1001, 'Server shutting down')
    await new Promise<void>((resolve) => {
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        resolve()
      }
      this.wsServer.close(finish)
      const forceCloseTimer = setTimeout(() => {
        for (const socket of this.wsServer.clients) socket.terminate()
        finish()
      }, 1_000)
      forceCloseTimer.unref()
    })
  }
}
