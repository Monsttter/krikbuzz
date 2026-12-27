import assert from 'node:assert/strict'
import test from 'node:test'
import { applyBallSnapshot, applyBallToSummary, nextReconnectDelay, orderMatchSummaries, oversFromLegalBalls, sequenceDecision, shouldOpenLiveFeed, snapshotIsCurrent, toMatchSummary } from '../lib/api/mapping.ts'
import { parsePublicUser, parseSessionUser } from '../lib/auth/public-user.ts'
import { subscribeMatchFeed } from '../lib/realtime/match-feed.ts'
import { matchListPresentation, mergeRealtimeMatchSummaries, rememberRealtimeMatchSummary } from '../lib/realtime/match-listing-state.ts'

const match = {
  id: 'sim-t20-000002', dataKind: 'simulated', status: 'live', competition: 'International T20 Series',
  matchLabel: 'Simulated T20 #2', format: 'T20', venue: null, city: null, startsAt: null,
  tossSummary: null, totalOvers: 20, result: null, winnerTeamCode: null, lastSequence: 17, activeInningsNumber: 1,
  teams: [{ code: 'AUS', name: 'Australia', shortName: 'Australia' }, { code: 'IND', name: 'India', shortName: 'India' }],
  innings: [{ number: 1, battingTeamCode: 'AUS', bowlingTeamCode: 'IND', runs: 80, wickets: 2, legalBalls: 47,
    overs: '7.5', targetRuns: null, oversLimit: 20, isComplete: false,
    extras: { wides: 2, noBalls: 0, byes: 1, legByes: 0 } }],
}

test('formats cricket overs from legal-ball integer counts', () => {
  assert.equal(oversFromLegalBalls(0), '0.0')
  assert.equal(oversFromLegalBalls(47), '7.5')
  assert.equal(oversFromLegalBalls(48), '8.0')
  assert.throws(() => oversFromLegalBalls(-1), RangeError)
})

test('maps nullable start time and preserves simulated classification', () => {
  const summary = toMatchSummary(match)
  assert.equal(summary.startsAt, null)
  assert.equal(summary.status, 'LIVE')
  assert.equal(summary.dataKind, 'simulated')
  assert.equal(summary.isSample, false)
  assert.equal(summary.venue, 'Venue unavailable')
})

test('orders recent simulated results numerically and remains stable after updates and rotation', () => {
  const completed = (id, number, sequence = 0) => ({ id, status: 'COMPLETED', startsAt: null, dataKind: 'simulated', simulatorMatchNumber: number, lastSequence: sequence })
  const unsorted = [completed('sim-t20-000012', 12), completed('demo', 0), completed('sim-t20-000003', 3)]
  assert.deepEqual(orderMatchSummaries('COMPLETED', unsorted).map((item) => item.id), ['sim-t20-000012', 'sim-t20-000003', 'demo'])
  const afterRefresh = unsorted.map((item) => ({ ...item, lastSequence: item.lastSequence + 100 }))
  assert.deepEqual(orderMatchSummaries('COMPLETED', afterRefresh).map((item) => item.id), ['sim-t20-000012', 'sim-t20-000003', 'demo'])
  const afterRotation = [completed('sim-t20-000013', 13), ...afterRefresh]
  assert.deepEqual(orderMatchSummaries('COMPLETED', afterRotation).map((item) => item.id), ['sim-t20-000013', 'sim-t20-000012', 'sim-t20-000003', 'demo'])
})

test('orders upcoming starts chronologically and prioritizes the discovered current live key', () => {
  const summary = (id, status, startsAt, simulatorMatchNumber = null) => ({ id, status, startsAt, dataKind: 'simulated', simulatorMatchNumber })
  const upcoming = [summary('later', 'UPCOMING', '2026-12-28T12:00:00Z'), summary('earlier', 'UPCOMING', '2026-12-27T12:00:00Z')]
  assert.deepEqual(orderMatchSummaries('UPCOMING', upcoming).map((item) => item.id), ['earlier', 'later'])
  const live = [summary('sim-t20-11', 'LIVE', null, 11), summary('sim-t20-12', 'LIVE', null, 12)]
  assert.deepEqual(orderMatchSummaries('LIVE', live, 'sim-t20-11').map((item) => item.id), ['sim-t20-11', 'sim-t20-12'])
})

test('shows skeleton only for initial loading and preserves cards through refresh failures', () => {
  assert.deepEqual(matchListPresentation(false, true, false), { showInitialSkeleton: true, showInitialError: false, showStaleNotice: false })
  assert.deepEqual(matchListPresentation(true, true, false), { showInitialSkeleton: false, showInitialError: false, showStaleNotice: false })
  assert.deepEqual(matchListPresentation(true, false, true), { showInitialSkeleton: false, showInitialError: false, showStaleNotice: true })
  assert.deepEqual(matchListPresentation(false, false, true), { showInitialSkeleton: false, showInitialError: true, showStaleNotice: false })
})

test('preserves the newest live snapshot when REST reconciliation is behind', () => {
  const initial = toMatchSummary(match)
  const first = applyBallToSummary(initial, { sequence: 18, inningsNumber: 1, batterRuns: 1, extraRuns: 0, extraType: null,
    isLegalDelivery: true, overNumber: 8, deliveryInOver: 1, batter: null, bowler: null, wicketType: null, dismissedPlayer: null,
    occurredAt: '2026-12-27T10:00:00.000Z', scoreAfterDelivery: { runs: 81, wickets: 2, legalBalls: 48, extras: match.innings[0].extras } })
  const latest = applyBallToSummary(first, { sequence: 19, inningsNumber: 1, batterRuns: 4, extraRuns: 0, extraType: null,
    isLegalDelivery: true, overNumber: 9, deliveryInOver: 1, batter: null, bowler: null, wicketType: null, dismissedPlayer: null,
    occurredAt: '2026-12-27T10:00:02.000Z', scoreAfterDelivery: { runs: 85, wickets: 2, legalBalls: 49, extras: match.innings[0].extras } })
  rememberRealtimeMatchSummary(latest)
  const reconciled = mergeRealtimeMatchSummaries([initial])[0]
  assert.deepEqual([reconciled.lastSequence, reconciled.scores[0].runs, reconciled.scores[0].overs], [19, 85, '8.1'])
  assert.equal(matchListPresentation(true, true, false).showInitialSkeleton, false)
})

test('completion reconciliation keeps completed records while adding a live successor', () => {
  const completed = { id: 'demo', status: 'COMPLETED', dataKind: 'simulated', simulatorMatchNumber: 0, startsAt: null, scores: [], lastSequence: 17 }
  const successor = { id: 'sim-t20-000001', status: 'LIVE', dataKind: 'simulated', simulatorMatchNumber: 1, startsAt: null, scores: [], lastSequence: 0 }
  assert.deepEqual(orderMatchSummaries('COMPLETED', [completed]).map((match) => match.id), ['demo'])
  assert.equal(mergeRealtimeMatchSummaries([completed, successor]).length, 2)
  assert.deepEqual(orderMatchSummaries('LIVE', [successor], successor.id).map((match) => match.id), ['sim-t20-000001'])
})

test('sequence transition distinguishes duplicate, next event, and replay gap', () => {
  assert.equal(sequenceDecision(17, 17), 'duplicate')
  assert.equal(sequenceDecision(17, 18), 'next')
  assert.equal(sequenceDecision(17, 20), 'gap')
})

test('stale REST snapshots are rejected and completed matches do not open live feeds', () => {
  assert.equal(snapshotIsCurrent(17, 18), false)
  assert.equal(snapshotIsCurrent(18, 18), true)
  assert.equal(shouldOpenLiveFeed('live'), true)
  assert.equal(shouldOpenLiveFeed('completed'), false)
  assert.equal(nextReconnectDelay(1_000), 2_000)
  assert.equal(nextReconnectDelay(10_000), 15_000)
})

test('public-user mapping only retains the approved profile fields', () => {
  const user = parsePublicUser({ id: 'user-id', email: 'fan@example.com', displayName: 'Cricket Fan', role: 'user',
    createdAt: '2026-12-27T00:00:00.000Z', accessToken: 'private-token', passwordHash: 'private-hash', isActive: true })
  assert.deepEqual(Object.keys(user).sort(), ['createdAt', 'displayName', 'email', 'id', 'role'])
  assert.equal('accessToken' in user, false)
})

test('session response distinguishes guest, authenticated admin, and invalid backend response', () => {
  assert.equal(parseSessionUser({ user: null }), null)
  const user = parseSessionUser({ user: { id: 'admin-id', email: 'admin@example.com', displayName: 'Admin', role: 'admin',
    createdAt: '2026-12-27T00:00:00.000Z', accessToken: 'must-not-escape', passwordHash: 'must-not-escape' } })
  assert.equal(user.role, 'admin')
  assert.deepEqual(Object.keys(user).sort(), ['createdAt', 'displayName', 'email', 'id', 'role'])
  assert.throws(() => parseSessionUser({ error: 'backend unavailable' }), /invalid session response/)
})

test('applies an authoritative post-delivery score once without adding event runs', () => {
  const ball = { sequence: 18, inningsNumber: 1, overNumber: 8, deliveryInOver: 1, batterRuns: 4, extraRuns: 0,
    extraType: null, isLegalDelivery: true, batter: null, bowler: null, wicketType: null, dismissedPlayer: null,
    occurredAt: '2026-12-27T10:00:00.000Z', scoreAfterDelivery: { runs: 84, wickets: 2, legalBalls: 48,
      extras: { wides: 2, noBalls: 0, byes: 1, legByes: 0 } } }
  const next = applyBallSnapshot(match, ball)
  assert.equal(next.lastSequence, 18)
  assert.deepEqual([next.innings[0].runs, next.innings[0].wickets, next.innings[0].legalBalls, next.innings[0].overs], [84, 2, 48, '8.0'])
  assert.equal(applyBallSnapshot(next, ball), null)
})

test('live header summary, scorecard aggregate, and stats aggregate map the same delivery snapshot', () => {
  const ball = { sequence: 18, inningsNumber: 1, overNumber: 8, deliveryInOver: 1, batterRuns: 4, extraRuns: 0,
    extraType: null, isLegalDelivery: true, batter: null, bowler: null, wicketType: null, dismissedPlayer: null,
    occurredAt: '2026-12-27T10:00:00.000Z', scoreAfterDelivery: { runs: 84, wickets: 2, legalBalls: 48,
      extras: { wides: 2, noBalls: 0, byes: 1, legByes: 0 } } }
  const matchState = applyBallSnapshot(match, ball)
  const listingState = applyBallToSummary(toMatchSummary(match), ball)
  assert.ok(matchState)
  assert.ok(listingState)
  const scorecardAggregate = matchState.innings.find((innings) => innings.number === 1)
  const statsAggregate = matchState.innings.find((innings) => innings.number === 1)
  assert.deepEqual([listingState.scores[0].runs, listingState.scores[0].wickets, listingState.scores[0].overs], [84, 2, '8.0'])
  assert.deepEqual([scorecardAggregate.runs, scorecardAggregate.wickets, scorecardAggregate.legalBalls, statsAggregate.runs], [84, 2, 48, 84])
})

test('dot, wicket, wide, and no-ball snapshots use authoritative totals and legal-ball counts', () => {
  const event = (sequence, legalBalls, runs, wickets, extras) => ({ sequence, inningsNumber: 1, overNumber: 8, deliveryInOver: sequence - 17,
    batterRuns: 0, extraRuns: 0, extraType: null, isLegalDelivery: true, batter: null, bowler: null,
    wicketType: null, dismissedPlayer: null, occurredAt: '2026-12-27T10:00:00.000Z',
    scoreAfterDelivery: { runs, wickets, legalBalls, extras } })
  let state = match
  state = applyBallSnapshot(state, event(18, 48, 80, 2, match.innings[0].extras)) // dot ball
  state = applyBallSnapshot(state, { ...event(19, 49, 80, 3, match.innings[0].extras), wicketType: 'bowled' })
  state = applyBallSnapshot(state, { ...event(20, 49, 81, 3, { ...match.innings[0].extras, wides: 3 }), extraType: 'wide', isLegalDelivery: false })
  state = applyBallSnapshot(state, { ...event(21, 49, 82, 3, { ...match.innings[0].extras, wides: 3, noBalls: 1 }), extraType: 'no_ball', isLegalDelivery: false })
  assert.deepEqual([state.innings[0].runs, state.innings[0].wickets, state.innings[0].legalBalls, state.innings[0].extras.wides, state.innings[0].extras.noBalls], [82, 3, 49, 3, 1])
})

test('rejects stale score snapshots and identifies replay gaps without double-counting', () => {
  assert.equal(applyBallSnapshot(match, { sequence: 17, inningsNumber: 1, scoreAfterDelivery: { runs: 1, wickets: 0, legalBalls: 1, extras: {} } }), null)
  assert.equal(sequenceDecision(18, 18), 'duplicate')
  assert.equal(sequenceDecision(18, 17), 'duplicate')
  assert.equal(sequenceDecision(18, 20), 'gap')
  assert.equal(snapshotIsCurrent(18, 19), false)
})

test('preserves completed innings when a REST snapshot activates the next innings', () => {
  const completedFirst = { ...match, innings: [{ ...match.innings[0], isComplete: true }] }
  const chase = { ...completedFirst, activeInningsNumber: 2, innings: [completedFirst.innings[0], {
    number: 2, battingTeamCode: 'IND', bowlingTeamCode: 'AUS', runs: 0, wickets: 0, legalBalls: 0, overs: '0.0',
    targetRuns: 81, oversLimit: 20, isComplete: false, extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 },
  }] }
  const next = applyBallSnapshot(chase, { sequence: 18, inningsNumber: 2, overNumber: 1, deliveryInOver: 1, batterRuns: 0, extraRuns: 0,
    extraType: null, isLegalDelivery: true, batter: null, bowler: null, wicketType: null, dismissedPlayer: null,
    occurredAt: '2026-12-27T10:00:00.000Z', scoreAfterDelivery: { runs: 1, wickets: 0, legalBalls: 1,
      extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 } } })
  assert.equal(next.innings.length, 2)
  assert.equal(next.innings[0].runs, 80)
  assert.equal(next.innings[1].runs, 1)
})

test('shares one WebSocket for same-match consumers and retains it across strict remount cleanup', async () => {
  const oldWebSocket = globalThis.WebSocket
  const sockets = []
  class FakeWebSocket {
    static OPEN = 1
    static CLOSING = 2
    constructor(url) { this.url = url; this.readyState = 1; sockets.push(this) }
    close() { this.readyState = 2; this.onclose?.() }
    sendMessage(message) { this.onmessage?.({ data: JSON.stringify(message) }) }
  }
  globalThis.WebSocket = FakeWebSocket
  process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN = 'ws://localhost:4000'
  try {
    const receivedA = []
    const receivedB = []
    const stopA = subscribeMatchFeed('strict-remount-test', 0, (event) => receivedA.push(event))
    const socket = sockets[0]
    const stopB = subscribeMatchFeed('strict-remount-test', 0, (event) => receivedB.push(event))
    assert.equal(sockets.length, 1)
    stopA()
    const stopRemount = subscribeMatchFeed('strict-remount-test', 0, () => undefined)
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(socket.readyState, 1)
    socket.sendMessage({ type: 'subscribed', matchId: 'strict-remount-test', since: 0, replayThrough: 0 })
    socket.sendMessage({ type: 'replay_complete', matchId: 'strict-remount-test', throughSequence: 0, lastSentSequence: 0 })
    socket.sendMessage({ type: 'ball', matchId: 'strict-remount-test', seq: 1, ball: {
      inningsNumber: 1, overNumber: 1, deliveryInOver: 1, batterRuns: 0, extraRuns: 0, extraType: null,
      isLegalDelivery: true, batter: null, bowler: null, wicketType: null, dismissedPlayer: null,
      occurredAt: '2026-12-27T10:00:00.000Z',
    }, score: { runs: 0, wickets: 0, legalBalls: 1, overs: '0.1', extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 } } })
    assert.equal(receivedA.filter((event) => event.type === 'ball').length, 0)
    assert.equal(receivedB.filter((event) => event.type === 'ball').length, 1)
    stopB()
    stopRemount()
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(socket.readyState, 2)
  } finally {
    delete process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN
    globalThis.WebSocket = oldWebSocket
  }
})

test('reconnects from the last accepted sequence and isolates other match keys', async () => {
  const oldWebSocket = globalThis.WebSocket
  const sockets = []
  class FakeWebSocket {
    static OPEN = 1
    static CLOSING = 2
    constructor(url) { this.url = url; this.readyState = 1; sockets.push(this) }
    close() { this.readyState = 2; this.onclose?.() }
    sendMessage(message) { this.onmessage?.({ data: JSON.stringify(message) }) }
  }
  globalThis.WebSocket = FakeWebSocket
  process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN = 'ws://localhost:4000'
  const ballMessage = (matchId, seq) => ({ type: 'ball', matchId, seq, ball: {
    inningsNumber: 1, overNumber: 1, deliveryInOver: seq, batterRuns: 0, extraRuns: 0, extraType: null,
    isLegalDelivery: true, batter: null, bowler: null, wicketType: null, dismissedPlayer: null,
    occurredAt: '2026-12-27T10:00:00.000Z',
  }, score: { runs: seq, wickets: 0, legalBalls: seq, overs: `0.${seq}`, extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 } } })
  try {
    const received = []
    const other = []
    const stop = subscribeMatchFeed('gap-recovery-test', 0, (event) => received.push(event))
    const stopOther = subscribeMatchFeed('other-match-test', 0, (event) => other.push(event))
    const first = sockets[0]
    const second = sockets[1]
    assert.match(first.url, /matchId=gap-recovery-test&since=0/)
    assert.match(second.url, /matchId=other-match-test&since=0/)
    first.sendMessage({ type: 'subscribed', matchId: 'gap-recovery-test', since: 0, replayThrough: 0 })
    first.sendMessage({ type: 'replay_complete', matchId: 'gap-recovery-test', throughSequence: 0, lastSentSequence: 0 })
    first.sendMessage(ballMessage('gap-recovery-test', 1))
    first.sendMessage(ballMessage('a-different-match', 2))
    first.sendMessage(ballMessage('gap-recovery-test', 3)) // sequence 2 is missing, so this socket closes
    assert.equal(first.readyState, 2)
    await new Promise((resolve) => setTimeout(resolve, 1_050))
    const resumed = sockets[2]
    assert.match(resumed.url, /matchId=gap-recovery-test&since=1/)
    resumed.sendMessage({ type: 'subscribed', matchId: 'gap-recovery-test', since: 1, replayThrough: 2 })
    resumed.sendMessage(ballMessage('gap-recovery-test', 2))
    resumed.sendMessage({ type: 'replay_complete', matchId: 'gap-recovery-test', throughSequence: 2, lastSentSequence: 2 })
    assert.deepEqual(received.filter((event) => event.type === 'ball').map((event) => event.sequence), [1, 2])
    assert.equal(other.filter((event) => event.type === 'ball').length, 0)
    stop()
    stopOther()
    await new Promise((resolve) => setTimeout(resolve, 5))
  } finally {
    delete process.env.NEXT_PUBLIC_KRIKBUZZ_WS_ORIGIN
    globalThis.WebSocket = oldWebSocket
  }
})
