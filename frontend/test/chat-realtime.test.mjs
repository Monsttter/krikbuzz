import assert from 'node:assert/strict'
import test from 'node:test'
import { allowBackendRoute, isTrustedSameOriginMutation, parseAskSubmission, parseChatHistorySearch, parseChatSubmission } from '../lib/server/api-allowlist.ts'
import { subscribeMatchFeed } from '../lib/realtime/match-feed.ts'
import { latestChatCursor, mergeChatMessages } from '../lib/realtime/chat-state.ts'
import { canSubmitChat, createChatAttempt, mapChatSubmitFailure } from '../lib/realtime/chat-submission.ts'
import { commentaryCursor, commentaryPositionLabel, mergeCommentaryItems } from '../lib/realtime/commentary-state.ts'
import { askTargetMatchKey } from '../lib/realtime/ask-state.ts'
import { isCommentaryPage } from '../lib/api/commentary-contract.ts'

test('chat adapter allowlist has public GET and authenticated same-origin POST contracts', () => {
  assert.deepEqual(allowBackendRoute('GET', ['matches', 'demo', 'chat']), { path: '/api/matches/demo/chat', auth: 'none', method: 'GET' })
  assert.deepEqual(allowBackendRoute('POST', ['matches', 'demo', 'chat']), { path: '/api/matches/demo/chat', auth: 'required', method: 'POST' })
  assert.equal(allowBackendRoute('DELETE', ['matches', 'demo', 'chat']), null)
  assert.equal(parseChatHistorySearch('?limit=20&after=9007199254740993'), '?limit=20&after=9007199254740993')
  for (const search of ['?other=x', '?after=1&before=2', '?limit=101', '?after=0', '?after=9223372036854775808']) assert.equal(parseChatHistorySearch(search), null)
  const valid = { idempotencyKey: '550e8400-e29b-41d4-a716-446655440000', text: 'Good over' }
  assert.deepEqual(parseChatSubmission(valid), valid)
  assert.equal(parseChatSubmission({ ...valid, userId: 'forged' }), null)
  assert.equal(parseChatSubmission({ ...valid, text: 'x'.repeat(281) }), null)
  assert.equal(isTrustedSameOriginMutation(new Request('https://krikbuzz.test/api/chat', { method: 'POST', headers: { origin: 'https://krikbuzz.test', 'sec-fetch-site': 'same-origin' } })), true)
  assert.equal(isTrustedSameOriginMutation(new Request('https://krikbuzz.test/api/chat', { method: 'POST', headers: { origin: 'https://evil.test', 'sec-fetch-site': 'cross-site' } })), false)
})

test('Ask adapter requires the session, uses a bounded strict body, and rejects forged fields', () => {
  assert.deepEqual(allowBackendRoute('POST', ['matches', 'demo', 'ask']), { path: '/api/matches/demo/ask', auth: 'required', method: 'POST' })
  assert.equal(allowBackendRoute('GET', ['matches', 'demo', 'ask']), null)
  assert.deepEqual(parseAskSubmission({ question: '  What is the score?  ' }), { question: 'What is the score?' })
  assert.equal(parseAskSubmission({ question: '😀'.repeat(160) })?.question.length, 320)
  assert.equal(parseAskSubmission({ question: '😀'.repeat(161) }), null)
  assert.equal(parseAskSubmission({ question: 'score', matchKey: 'other' }), null)
})

test('global Ask follows simulator rotation while explicit Ask remains match-scoped', () => {
  assert.equal(askTargetMatchKey(undefined, 'simulated-2'), 'simulated-2')
  assert.equal(askTargetMatchKey('demo', 'simulated-2'), 'demo')
  assert.equal(askTargetMatchKey(undefined, null), null)
})

test('chat frames share one match socket and never advance or interrupt delivery sequence handling', async () => {
  const previous = globalThis.WebSocket
  const sockets = []
  class FakeWebSocket {
    static OPEN = 1
    static CLOSING = 2
    constructor(url) { this.url = url; this.readyState = 1; sockets.push(this) }
    close() { this.readyState = 2; this.onclose?.() }
    sendMessage(value) { this.onmessage?.({ data: JSON.stringify(value) }) }
  }
  globalThis.WebSocket = FakeWebSocket
  process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN = 'ws://localhost:4000'
  try {
    const received = []
    const stopA = subscribeMatchFeed('chat-frame-demo', 0, (event) => received.push(event))
    const stopB = subscribeMatchFeed('chat-frame-demo', 0, (event) => received.push(event))
    assert.equal(sockets.length, 1)
    const socket = sockets[0]
    socket.sendMessage({ type: 'subscribed', matchId: 'chat-frame-demo', since: 0, replayThrough: 0 })
    socket.sendMessage({ type: 'replay_complete', matchId: 'chat-frame-demo', throughSequence: 0, lastSentSequence: 0 })
    const message = { id: 'd2aa490c-e0b6-4b5a-b592-264e338f1b12', sequence: '9007199254740993', text: 'Good over', author: { displayName: 'Fan' }, createdAt: '2026-12-27T12:00:00.000Z' }
    socket.sendMessage({ type: 'chat_message', matchId: 'chat-frame-demo', message })
    socket.sendMessage({ type: 'chat_message', matchId: 'chat-frame-demo', message })
    socket.sendMessage({ type: 'ball', matchId: 'chat-frame-demo', seq: 1, ball: { inningsNumber: 1, overNumber: 1, deliveryInOver: 1, batterRuns: 0, extraRuns: 0, extraType: null, isLegalDelivery: true, batter: null, bowler: null, wicketType: null, dismissedPlayer: null, occurredAt: '2026-12-27T12:00:01.000Z' }, score: null })
    assert.equal(socket.readyState, 1)
    assert.equal(received.filter((event) => event.type === 'chat').length, 4)
    assert.deepEqual(received.filter((event) => event.type === 'ball').map((event) => event.sequence), [1, 1])
    stopA(); stopB()
    await new Promise((resolve) => setTimeout(resolve, 5))
  } finally {
    delete process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN
    globalThis.WebSocket = previous
  }
})

test('late Fan Zone subscribers receive current shared state, realtime chat, and reconnect transitions without another socket', async () => {
  const previous = globalThis.WebSocket
  const sockets = []
  class FakeWebSocket {
    static OPEN = 1
    static CLOSING = 2
    constructor(url) { this.url = url; this.readyState = 1; sockets.push(this) }
    close() { this.readyState = 2; this.onclose?.() }
    sendMessage(value) { this.onmessage?.({ data: JSON.stringify(value) }) }
  }
  globalThis.WebSocket = FakeWebSocket
  process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN = 'ws://localhost:4000'
  try {
    const headerEvents = []
    const fanZoneEvents = []
    const stopHeader = subscribeMatchFeed('fan-zone-shared-state', 0, (event) => headerEvents.push(event))
    assert.deepEqual(headerEvents.filter((event) => event.type === 'state').map((event) => event.state), ['connecting'])
    const socket = sockets[0]
    socket.sendMessage({ type: 'replay_complete', matchId: 'fan-zone-shared-state', throughSequence: 0, lastSentSequence: 0 })
    assert.equal(headerEvents.at(-1).state, 'live')

    // Navigating from the already-connected Overview mounts Fan Zone after the socket is live.
    const stopFanZone = subscribeMatchFeed('fan-zone-shared-state', 0, (event) => fanZoneEvents.push(event))
    assert.deepEqual(fanZoneEvents.map((event) => event.type === 'state' ? event.state : event.type), ['live'])
    assert.equal(sockets.length, 1)

    const message = { id: 'd2aa490c-e0b6-4b5a-b592-264e338f1b14', sequence: '21', text: 'Great over', author: { displayName: 'Fan' }, createdAt: '2026-12-27T12:00:00.000Z' }
    socket.sendMessage({ type: 'chat_message', matchId: 'fan-zone-shared-state', message })
    assert.equal(headerEvents.filter((event) => event.type === 'chat').length, 1)
    assert.equal(fanZoneEvents.filter((event) => event.type === 'chat').length, 1)
    assert.equal(mergeChatMessages([], [message, message]).length, 1)

    socket.close()
    assert.equal(fanZoneEvents.at(-1).state, 'reconnecting')
    await new Promise((resolve) => setTimeout(resolve, 1_050))
    assert.equal(sockets.length, 2)
    assert.equal(fanZoneEvents.at(-1).state, 'reconnecting')
    sockets[1].sendMessage({ type: 'replay_complete', matchId: 'fan-zone-shared-state', throughSequence: 0, lastSentSequence: 0 })
    assert.equal(fanZoneEvents.at(-1).state, 'live')
    stopHeader(); stopFanZone()
    await new Promise((resolve) => setTimeout(resolve, 5))
  } finally {
    delete process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN
    globalThis.WebSocket = previous
  }
})

test('match switching keeps state and sockets isolated while same-match subscribers share one socket', async () => {
  const previous = globalThis.WebSocket
  const sockets = []
  class FakeWebSocket {
    static OPEN = 1
    static CLOSING = 2
    constructor(url) { this.url = url; this.readyState = 1; sockets.push(this) }
    close() { this.readyState = 2; this.onclose?.() }
    sendMessage(value) { this.onmessage?.({ data: JSON.stringify(value) }) }
  }
  globalThis.WebSocket = FakeWebSocket
  process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN = 'ws://localhost:4000'
  try {
    const oldMatch = []
    const newMatch = []
    const stopOldA = subscribeMatchFeed('fan-zone-switch-a', 0, (event) => oldMatch.push(event))
    const stopOldB = subscribeMatchFeed('fan-zone-switch-a', 0, () => undefined)
    const stopNew = subscribeMatchFeed('fan-zone-switch-b', 0, (event) => newMatch.push(event))
    assert.equal(sockets.length, 2)
    sockets[0].sendMessage({ type: 'replay_complete', matchId: 'fan-zone-switch-a', throughSequence: 0, lastSentSequence: 0 })
    sockets[1].sendMessage({ type: 'replay_complete', matchId: 'fan-zone-switch-b', throughSequence: 0, lastSentSequence: 0 })
    assert.equal(oldMatch.at(-1).state, 'live')
    assert.equal(newMatch.at(-1).state, 'live')
    const message = { id: 'd2aa490c-e0b6-4b5a-b592-264e338f1b15', sequence: '1', text: 'New match', author: { displayName: 'Fan' }, createdAt: '2026-12-27T12:00:00.000Z' }
    sockets[1].sendMessage({ type: 'chat_message', matchId: 'fan-zone-switch-b', message })
    assert.equal(oldMatch.filter((event) => event.type === 'chat').length, 0)
    assert.equal(newMatch.filter((event) => event.type === 'chat').length, 1)
    stopOldA(); stopOldB(); stopNew()
    await new Promise((resolve) => setTimeout(resolve, 5))
  } finally {
    delete process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN
    globalThis.WebSocket = previous
  }
})

test('offline state suspends sockets and repeated online transitions resume one shared feed with cleanup', async () => {
  const previousWebSocket = globalThis.WebSocket
  const previousWindow = globalThis.window
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const sockets = []
  const handlers = new Map()
  const fakeWindow = {
    addEventListener(type, handler) { handlers.set(type, [...(handlers.get(type) ?? []), handler]) },
    removeEventListener(type, handler) { handlers.set(type, (handlers.get(type) ?? []).filter((value) => value !== handler)) },
    dispatch(type) { for (const handler of [...(handlers.get(type) ?? [])]) handler() },
  }
  class FakeWebSocket {
    static OPEN = 1
    static CLOSING = 2
    constructor(url) { this.url = url; this.readyState = 1; sockets.push(this) }
    close() { this.readyState = 2; this.onclose?.() }
    sendMessage(value) { this.onmessage?.({ data: JSON.stringify(value) }) }
  }
  globalThis.WebSocket = FakeWebSocket
  globalThis.window = fakeWindow
  const network = { onLine: false }
  Object.defineProperty(globalThis, 'navigator', { value: network, configurable: true })
  process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN = 'ws://localhost:4000'
  try {
    const received = []
    const stop = subscribeMatchFeed('network-lifecycle', 0, (event) => received.push(event))
    assert.equal(sockets.length, 0, 'initial offline hint must avoid opening a socket')
    assert.equal(received.at(-1).state, 'offline')
    fakeWindow.dispatch('offline')
    assert.equal(sockets.length, 0)

    network.onLine = true
    fakeWindow.dispatch('online')
    assert.deepEqual(received.filter((event) => event.type === 'state').slice(-1)[0].state, 'reconnecting')
    assert.equal(sockets.length, 1)
    sockets[0].sendMessage({ type: 'replay_complete', matchId: 'network-lifecycle', throughSequence: 0, lastSentSequence: 0 })
    assert.equal(received.at(-1).state, 'live')

    network.onLine = false
    fakeWindow.dispatch('offline')
    fakeWindow.dispatch('offline')
    assert.equal(received.filter((event) => event.type === 'state' && event.state === 'offline').length, 2)
    assert.equal(sockets[0].readyState, 2)
    network.onLine = true
    fakeWindow.dispatch('online')
    fakeWindow.dispatch('online')
    assert.equal(sockets.length, 2, 'repeated online events must create only one socket')
    sockets[1].sendMessage({ type: 'replay_complete', matchId: 'network-lifecycle', throughSequence: 0, lastSentSequence: 0 })
    assert.equal(received.at(-1).state, 'live')

    stop()
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal((handlers.get('offline') ?? []).length, 0)
    assert.equal((handlers.get('online') ?? []).length, 0)
    fakeWindow.dispatch('offline'); fakeWindow.dispatch('online')
    assert.equal(sockets.length, 2, 'idle cleanup must prevent later network events from opening sockets')
  } finally {
    delete process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN
    globalThis.WebSocket = previousWebSocket
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator)
    else delete globalThis.navigator
  }
})

test('online browser with an unavailable backend becomes reconnecting after a bounded readiness timeout', () => {
  const previousWebSocket = globalThis.WebSocket
  const previousSetTimeout = globalThis.setTimeout
  const previousClearTimeout = globalThis.clearTimeout
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const sockets = []
  const timers = []
  class FakeWebSocket {
    static OPEN = 1
    static CLOSING = 2
    constructor(url) { this.url = url; this.readyState = 1; sockets.push(this) }
    close() { this.readyState = 2; this.onclose?.() }
  }
  globalThis.WebSocket = FakeWebSocket
  globalThis.setTimeout = (callback, delay) => { const timer = { callback, delay, cancelled: false }; timers.push(timer); return timer }
  globalThis.clearTimeout = (timer) => { if (timer) timer.cancelled = true }
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true })
  process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN = 'ws://localhost:4000'
  try {
    const received = []
    const stop = subscribeMatchFeed('websocket-handshake-timeout', 0, (event) => received.push(event))
    const readiness = timers.find((timer) => timer.delay === 20_000)
    assert.ok(readiness, 'a connection that never becomes ready must have a bounded timeout')
    readiness.callback()
    assert.equal(sockets[0].readyState, 2)
    assert.deepEqual(received.filter((event) => event.type === 'state').map((event) => event.state), ['connecting', 'reconnecting'])
    assert.equal(received.some((event) => event.type === 'state' && event.state === 'live'), false)
    stop()
    timers.findLast((timer) => timer.delay === 0)?.callback()
    assert.equal(timers.every((timer) => timer.cancelled), true, 'unmount must clear the retry and readiness timers')
  } finally {
    delete process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN
    globalThis.WebSocket = previousWebSocket
    globalThis.setTimeout = previousSetTimeout
    globalThis.clearTimeout = previousClearTimeout
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator)
    else delete globalThis.navigator
  }
})

test('commentary frames share the match socket and remain independent from delivery cursors', async () => {
  const previous = globalThis.WebSocket
  const sockets = []
  class FakeWebSocket { static OPEN = 1; static CLOSING = 2; constructor(url) { this.url = url; this.readyState = 1; sockets.push(this) } close() { this.readyState = 2; this.onclose?.() } sendMessage(value) { this.onmessage?.({ data: JSON.stringify(value) }) } }
  globalThis.WebSocket = FakeWebSocket
  process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN = 'ws://localhost:4000'
  try {
    const received = []
    const stop = subscribeMatchFeed('commentary-demo', 4, (event) => received.push(event))
    assert.equal(sockets.length, 1)
    const socket = sockets[0]
    socket.sendMessage({ type: 'replay_complete', matchId: 'commentary-demo', throughSequence: 4, lastSentSequence: 4 })
    const item = { id: 'd2aa490c-e0b6-4b5a-b592-264e338f1b13', entryType: 'delivery', text: 'Fallback text.', aiGenerated: false, source: 'deterministic', occurredAt: '2026-12-27T12:00:00.000Z', deliverySequence: 5, delivery: { inningsNumber: 1, notation: '1.1', attempt: 1, batter: null, bowler: null } }
    socket.sendMessage({ type: 'commentary', matchId: 'commentary-demo', item })
    socket.sendMessage({ type: 'commentary', matchId: 'another-match', item })
    assert.equal(received.filter((event) => event.type === 'commentary').length, 1)
    assert.deepEqual(received.filter((event) => event.type === 'ball'), [])
    stop()
    await new Promise((resolve) => setTimeout(resolve, 5))
  } finally { delete process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN; globalThis.WebSocket = previous }
})

const commentary = (sequence, overrides = {}) => ({
  id: `d2aa490c-e0b6-4b5a-b592-${String(sequence).padStart(12, '0')}`,
  entryType: 'delivery', text: `Event ${sequence}.`, aiGenerated: false, source: 'deterministic',
  occurredAt: `2026-12-27T12:00:${String(30 - sequence).padStart(2, '0')}.000Z`, deliverySequence: sequence,
  delivery: { inningsNumber: sequence >= 10 ? 2 : 1, notation: sequence >= 10 ? '1.2' : '1.5', attempt: sequence >= 10 ? 2 : 5, batter: null, bowler: null },
  ...overrides,
})

test('commentary initial HTTP page is newest-first by delivery sequence, not occurredAt', () => {
  const items = mergeCommentaryItems([], [commentary(3), commentary(1), commentary(2)])
  assert.deepEqual(items.map((item) => item.deliverySequence), [3, 2, 1])
})

test('realtime commentary inserts new sequences near the top and delayed out-of-order events in sequence order', () => {
  const initial = mergeCommentaryItems([], [commentary(4), commentary(3)])
  const afterNew = mergeCommentaryItems(initial, [commentary(6)])
  assert.deepEqual(afterNew.map((item) => item.deliverySequence), [6, 4, 3])
  const delayed = mergeCommentaryItems(afterNew, [commentary(5)])
  assert.deepEqual(delayed.map((item) => item.deliverySequence), [6, 5, 4, 3])
})

test('loading older commentary appends below newer items and duplicate HTTP/WebSocket entries are suppressed', () => {
  const newest = mergeCommentaryItems([], [commentary(9), commentary(8)])
  const withOlder = mergeCommentaryItems(newest, [commentary(7), commentary(6)])
  assert.deepEqual(withOlder.map((item) => item.deliverySequence), [9, 8, 7, 6])
  const reconciled = mergeCommentaryItems(withOlder, [commentary(9, { text: 'canonical refresh' }), commentary(10)])
  assert.deepEqual(reconciled.map((item) => item.deliverySequence), [10, 9, 8, 7, 6])
  assert.equal(reconciled.filter((item) => item.deliverySequence === 9).length, 1)
  assert.equal(reconciled.find((item) => item.deliverySequence === 9)?.text, 'canonical refresh')
})

test('commentary ordering follows match sequence through innings changes and preserves illegal attempt positions', () => {
  const firstInnings = commentary(11, { delivery: { inningsNumber: 1, notation: '20.7', attempt: 7, batter: null, bowler: null } })
  const secondInnings = commentary(12, { delivery: { inningsNumber: 2, notation: '1.1', attempt: 1, batter: null, bowler: null } })
  const illegal = commentary(13, { delivery: { inningsNumber: 2, notation: '1.3', attempt: 3, batter: null, bowler: null } })
  const items = mergeCommentaryItems([], [firstInnings, secondInnings, illegal])
  assert.deepEqual(items.map((item) => item.deliverySequence), [13, 12, 11])
  assert.equal(items[0].delivery.notation, '1.3')
  assert.equal(items[0].delivery.attempt, 3)
  assert.equal(commentaryPositionLabel(items[0]), 'Innings 2 · event position 1.3 · attempt 3')
  assert.equal(commentaryPositionLabel(commentary(14, { delivery: null })), null)
  assert.equal(commentaryPositionLabel(commentary(15, { delivery: { inningsNumber: 1, notation: 'NaN.5', attempt: 5, batter: null, bowler: null } })), null)
})

test('reconnection reconciliation merges newest HTTP history without duplicate commentary', () => {
  const beforeReconnect = mergeCommentaryItems([], [commentary(20), commentary(18)])
  const afterReconnect = mergeCommentaryItems(beforeReconnect, [commentary(21), commentary(20), commentary(19)])
  assert.deepEqual(afterReconnect.map((item) => item.deliverySequence), [21, 20, 19, 18])
  assert.equal(new Set(afterReconnect.map((item) => item.id)).size, afterReconnect.length)
  const cursorItem = afterReconnect.at(-1)
  assert.deepEqual(JSON.parse(Buffer.from(commentaryCursor(cursorItem), 'base64url').toString()), { occurredAt: cursorItem.occurredAt, id: cursorItem.id })
})

test('commentary API validation accepts explicit AI-assisted template provenance', () => {
  const entry = { id: '00000000-0000-4000-8000-000000000001', entryType: 'delivery', text: 'Four. Score 4/0 after 0.1 overs.',
    aiGenerated: true, source: 'ai_assisted_template', occurredAt: '2026-12-27T12:00:00.000Z', deliverySequence: 1, delivery: null }
  assert.equal(isCommentaryPage({ matchId: 'demo', items: [entry], nextCursor: null, hasMore: false }), true)
  assert.equal(isCommentaryPage({ matchId: 'demo', items: [{ ...entry, aiGenerated: false }], nextCursor: null, hasMore: false }), false)
})

test('history and live messages merge by identity and bigint room order without losing the reconnect cursor', () => {
  const message = (sequence, id = `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`) => ({ id, sequence: String(sequence), text: `m${sequence}`, author: { displayName: 'Fan' }, createdAt: '2026-12-27T12:00:00.000Z' })
  const initial = [message('9007199254740992'), message('9007199254740993')]
  const live = [message('9007199254740995'), message('9007199254740994'), message('9007199254740993')]
  const merged = mergeChatMessages(initial, live)
  assert.deepEqual(merged.map((item) => item.sequence), ['9007199254740992', '9007199254740993', '9007199254740994', '9007199254740995'])
  assert.equal(latestChatCursor(merged), '9007199254740995')
  assert.deepEqual(mergeChatMessages(merged, [message('9007199254740993')]).map((item) => item.id), merged.map((item) => item.id))
  assert.equal(mergeChatMessages(Array.from({ length: 510 }, (_, index) => message(index + 1)), []).length, 500)
})

test('chat submission gates guests, retains uncertain idempotency keys and maps permanent errors without retry', () => {
  assert.equal(canSubmitChat(null, false, 'hello', false), false)
  assert.equal(canSubmitChat('user-1', true, 'hello', false), false)
  assert.equal(canSubmitChat('user-1', false, '😀'.repeat(280), false), true)
  assert.equal(canSubmitChat('user-1', false, '😀'.repeat(281), false), false)
  const first = createChatAttempt('same text', '12', null, false)
  assert.equal(createChatAttempt('same text', '99', first, true), first)
  assert.notEqual(createChatAttempt('changed text', '12', first, true).key, first.key)
  assert.equal(mapChatSubmitFailure({ message: 'network', status: 0 }).retryable, true)
  assert.equal(mapChatSubmitFailure({ message: 'rejected', status: 422 }).clearKey, true)
  assert.equal(mapChatSubmitFailure({ message: 'conflict', status: 409 }).retryable, false)
  assert.equal(mapChatSubmitFailure({ message: 'slow down', status: 429, retryAfter: '8' }).retryAfter, '8')
  assert.equal(mapChatSubmitFailure({ message: 'provider down', status: 503 }).retryable, false)
})
