import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import WebSocket from 'ws'
import { CommittedDeliveryBus, commitThenNotify } from '../src/realtime/committed-delivery-bus'
import { CommittedChatBus } from '../src/realtime/committed-chat-bus'
import { CommittedCommentaryBus } from '../src/realtime/committed-commentary-bus'
import type { MatchBallDto } from '../src/types/match-api'
import { isAllowedOrigin, isSlowConsumer, loadWebSocketConfig } from '../src/websocket/config'
import { OrderedReplayDispatcher, type ReplaySource } from '../src/websocket/ordered-replay-dispatcher'
import { makeBallMessage, serializeServerMessage } from '../src/websocket/protocol'
import { LiveMatchWebSocketServer } from '../src/websocket/live-match-websocket-server'
import { validateUpgradeTarget } from '../src/websocket/validation'

function ball(sequence: number): MatchBallDto {
  return {
    sequence,
    inningsNumber: 2,
    overNumber: 18,
    deliveryInOver: sequence,
    batterRuns: 1,
    extraRuns: 0,
    extraType: null,
    isLegalDelivery: true,
    batter: null,
    bowler: null,
    wicketType: null,
    dismissedPlayer: null,
    occurredAt: '2026-12-27T12:00:00.000Z',
    scoreAfterDelivery: {
      runs: 157 + sequence,
      wickets: 4,
      legalBalls: 104 + sequence,
      extras: { wides: 6, noBalls: 1, byes: 0, legByes: 3 },
    },
  }
}

class FakeSource implements ReplaySource {
  records: MatchBallDto[] = []
  duplicateFirstAfter?: number
  async getReplayBoundary(matchId: string) { return { matchId, lastSequence: this.records.at(-1)?.sequence ?? 0 } }
  async getBallsThrough(_matchId: string, since: number, limit: number, throughSequence: number) {
    const eligible = this.records.filter((row) => row.sequence > since && row.sequence <= throughSequence)
    return { balls: eligible.slice(0, limit), hasMore: eligible.length > limit }
  }
  async getBalls(_matchId: string, since: number, limit: number) {
    const eligible = this.records.filter((row) => row.sequence > since)
    if (this.duplicateFirstAfter === since && this.records[0]) eligible.unshift(this.records[0])
    const balls = eligible.slice(0, limit)
    return { balls, hasMore: eligible.length > limit, lastSequence: this.records.at(-1)?.sequence ?? 0 }
  }
}

function callbacks(events: unknown[]) {
  return {
    subscribed: (_matchId: string, _since: number, _through: number) => { events.push('subscribed'); return true },
    ball: (_matchId: string, delivery: MatchBallDto) => { events.push(`ball:${delivery.sequence}`); return true },
    replayComplete: (_matchId: string, through: number) => { events.push(`replay:${through}`); return true },
    failed: (error: Error) => { events.push(`error:${error.message}`) },
  }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

test('validates exact WebSocket path and strict match cursor query', () => {
  assert.deepEqual(validateUpgradeTarget('/ws?matchId=demo'), { ok: true, matchId: 'demo', since: 0 })
  assert.deepEqual(validateUpgradeTarget('/ws?matchId=demo&since=12'), { ok: true, matchId: 'demo', since: 12 })
  for (const target of [
    '/not-ws?matchId=demo', '/ws', '/ws?matchId=demo&since=-1', '/ws?matchId=demo&since=1.5',
    '/ws?matchId=demo&since=9007199254740992', '/ws?matchId=demo&matchId=demo',
    '/ws?matchId=demo&since=0&since=1', '/ws?matchId=demo&extra=x', '//example.test/ws?matchId=demo',
  ]) assert.equal(validateUpgradeTarget(target).ok, false, target)
})

test('validates origins and bounded WebSocket configuration', () => {
  assert.equal(isAllowedOrigin('http://localhost:3000', ['http://localhost:3000']), true)
  assert.equal(isAllowedOrigin('https://evil.example', ['http://localhost:3000']), false)
  assert.equal(isAllowedOrigin(undefined, []), true)
  assert.equal(loadWebSocketConfig({ WS_REPLAY_PAGE_SIZE: '12' }).replayPageSize, 12)
  assert.throws(() => loadWebSocketConfig({ WS_REPLAY_PAGE_SIZE: '0' }), /between/)
  assert.equal(isSlowConsumer(100, 20, 119), true)
  assert.equal(isSlowConsumer(100, 19, 119), false)
})

test('serializes ball protocol with event score snapshot and safe sequence', () => {
  const message = makeBallMessage('demo', ball(1))
  assert.equal(message.type, 'ball')
  assert.equal(message.seq, 1)
  assert.equal(message.score?.overs, '17.3')
  assert.equal(message.score?.runs, 158)
  assert.equal(JSON.parse(serializeServerMessage(message)).matchId, 'demo')
  assert.equal(makeBallMessage('demo', { ...ball(2), scoreAfterDelivery: null }).score, null)
})

test('dispatcher orders pages, suppresses duplicates, and drains a notification received during replay', async () => {
  const source = new FakeSource()
  source.records = [ball(1)]
  const enteredPageRead = deferred()
  const releasePageRead = deferred()
  const originalRead = source.getBallsThrough.bind(source)
  let blockOnce = true
  source.getBallsThrough = async (...args) => {
    if (blockOnce) {
      blockOnce = false
      enteredPageRead.resolve()
      await releasePageRead.promise
    }
    return originalRead(...args)
  }
  const events: unknown[] = []
  const dispatcher = new OrderedReplayDispatcher('demo', 0, 1, source, callbacks(events))
  const started = dispatcher.start()
  await enteredPageRead.promise
  source.records.push(ball(2))
  dispatcher.wake()
  releasePageRead.resolve()
  await started
  assert.deepEqual(events, ['subscribed', 'ball:1', 'replay:1', 'ball:2'])
  assert.equal(dispatcher.lastSentSequence, 2)

  const duplicateSource = new FakeSource()
  duplicateSource.records = [ball(1), ball(2)]
  duplicateSource.getReplayBoundary = async (matchId) => ({ matchId, lastSequence: 1 })
  duplicateSource.duplicateFirstAfter = 1
  const duplicateEvents: unknown[] = []
  const duplicateDispatcher = new OrderedReplayDispatcher('demo', 1, 10, duplicateSource, callbacks(duplicateEvents))
  await duplicateDispatcher.start()
  assert.deepEqual(duplicateEvents, ['subscribed', 'replay:1', 'ball:2'])
})

test('out-of-order committed notifications still dispatch rows in database sequence order', async () => {
  const source = new FakeSource()
  const events: unknown[] = []
  const done = deferred()
  const observed = callbacks(events)
  observed.ball = (_matchId, delivery) => {
    events.push(`ball:${delivery.sequence}`)
    if (delivery.sequence === 2) done.resolve()
    return true
  }
  const dispatcher = new OrderedReplayDispatcher('demo', 0, 10, source, observed)
  await dispatcher.start()
  source.records = [ball(1), ball(2)]
  const bus = new CommittedDeliveryBus()
  const unsubscribe = bus.subscribe(() => dispatcher.wake())
  bus.publish({ matchId: 'demo', sequence: 2 })
  bus.publish({ matchId: 'demo', sequence: 1 })
  await done.promise
  unsubscribe()
  assert.deepEqual(events.slice(-2), ['ball:1', 'ball:2'])
})

test('dispatcher reports sequence gaps instead of silently skipping them', async () => {
  const source = new FakeSource()
  source.records = [ball(2)]
  const events: unknown[] = []
  const dispatcher = new OrderedReplayDispatcher('demo', 0, 10, source, callbacks(events))
  await dispatcher.start()
  assert.equal(dispatcher.isClosed, true)
  assert.deepEqual(events, ['subscribed', 'error:Delivery history contains a sequence gap'])
})

test('post-commit notification happens only after commit and isolates listener failures', async () => {
  const bus = new CommittedDeliveryBus()
  let committed = false
  let notifiedAfterCommit = false
  let secondListenerCalled = false
  bus.subscribe(() => { notifiedAfterCommit = committed; throw new Error('listener fault') })
  bus.subscribe(async () => { secondListenerCalled = true; throw new Error('async listener fault') })
  await commitThenNotify(async () => { committed = true }, { matchId: 'demo', sequence: 1 }, bus)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(notifiedAfterCommit, true)
  assert.equal(secondListenerCalled, true)

  let published = false
  const noPublishBus = new CommittedDeliveryBus()
  noPublishBus.subscribe(() => { published = true })
  await assert.rejects(commitThenNotify(async () => { throw new Error('commit failed') }, { matchId: 'demo', sequence: 2 }, noPublishBus))
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(published, false)
})

test('WebSocket lifecycle sends subscription boundary and removes closed rooms', async () => {
  const source = new FakeSource()
  const bus = new CommittedDeliveryBus()
  const config = loadWebSocketConfig({ WS_RECONCILE_INTERVAL_MS: '0' })
  const server = createServer((_request, response) => { response.writeHead(404); response.end() })
  const gateway = new LiveMatchWebSocketServer(server, source, config, bus)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=demo&since=0`)
  const received: Array<{ type?: string }> = []
  const pending = new Map<string, Array<() => void>>()
  socket.on('message', (data) => {
    const message = JSON.parse(data.toString()) as { type?: string }
    received.push(message)
    for (const resolve of pending.get(message.type ?? '') ?? []) resolve()
    pending.delete(message.type ?? '')
  })
  function waitFor(type: string): Promise<void> {
    if (received.some((message) => message.type === type)) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), 1_000)
      const complete = () => { clearTimeout(timeout); resolve() }
      pending.set(type, [...(pending.get(type) ?? []), complete])
    })
  }
  try {
    const subscribed = waitFor('subscribed')
    const replayDone = waitFor('replay_complete')
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve)
      socket.once('error', reject)
    })
    await Promise.all([subscribed, replayDone])
    assert.equal(gateway.activeSubscriptionCount, 1)
    assert.equal(gateway.activeRoomCount, 1)
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()))
    socket.close()
    await closed
    for (let attempt = 0; gateway.activeSubscriptionCount !== 0 && attempt < 20; attempt += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    assert.equal(gateway.activeSubscriptionCount, 0)
    assert.equal(gateway.activeRoomCount, 0)
    await gateway.close()
  } finally {
    if (socket.readyState === WebSocket.OPEN) socket.terminate()
    await gateway.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('match room sends isolated chat frames interleaved with deliveries without changing delivery replay', async () => {
  const source = new FakeSource()
  const deliveryBus = new CommittedDeliveryBus()
  const chatBus = new CommittedChatBus()
  const commentaryBus = new CommittedCommentaryBus()
  const config = loadWebSocketConfig({ WS_RECONCILE_INTERVAL_MS: '0' })
  const server = createServer((_request, response) => { response.writeHead(404); response.end() })
  const gateway = new LiveMatchWebSocketServer(server, source, config, deliveryBus, chatBus, commentaryBus)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=demo&since=0`)
  const received: Array<Record<string, unknown>> = []
  socket.on('message', (data) => received.push(JSON.parse(data.toString()) as Record<string, unknown>))
  const waitFor = async (predicate: () => boolean) => {
    const started = Date.now()
    while (!predicate()) { if (Date.now() - started > 1_000) throw new Error('Timed out waiting for websocket event'); await new Promise((resolve) => setTimeout(resolve, 5)) }
  }
  try {
    await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    await waitFor(() => received.some((message) => message.type === 'replay_complete'))
    const message = { id: 'd2aa490c-e0b6-4b5a-b592-264e338f1b12', sequence: '9007199254740993', text: 'Great over!', author: { displayName: 'Cricket Fan' }, createdAt: '2026-12-27T12:00:00.000Z' }
    chatBus.publish({ matchKey: 'some-other-match', message })
    chatBus.publish({ matchKey: 'demo', message })
    const commentary = { id: 'd2aa490c-e0b6-4b5a-b592-264e338f1b13', entryType: 'delivery' as const, text: 'A recorded delivery comment.', aiGenerated: false, source: 'deterministic' as const, occurredAt: '2026-12-27T12:00:00.000Z', deliverySequence: 1, delivery: { inningsNumber: 1, notation: '1.1', attempt: 1, batter: null, bowler: null } }
    commentaryBus.publish({ matchKey: 'some-other-match', item: commentary })
    commentaryBus.publish({ matchKey: 'demo', item: commentary })
    await waitFor(() => received.some((event) => event.type === 'chat_message'))
    await waitFor(() => received.some((event) => event.type === 'commentary'))
    source.records.push(ball(1))
    deliveryBus.publish({ matchId: 'demo', sequence: 1 })
    await waitFor(() => received.some((event) => event.type === 'ball'))
    assert.equal(received.filter((event) => event.type === 'chat_message').length, 1)
    assert.equal(received.filter((event) => event.type === 'commentary').length, 1)
    assert.equal((received.find((event) => event.type === 'chat_message')?.message as { sequence: string }).sequence, '9007199254740993')
    assert.deepEqual(received.filter((event) => event.type === 'ball').map((event) => event.seq), [1])
  } finally {
    if (socket.readyState === WebSocket.OPEN) socket.terminate()
    await gateway.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
