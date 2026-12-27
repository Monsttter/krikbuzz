import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DeliveryInputError,
  deliveryPayloadMatches,
  limitedOversResult,
  normalizeDeliveryInput,
  nextEventPosition,
  scoreDelivery,
  type InningsScoreState,
} from '../src/services/delivery-scoring'
import { assertDedicatedLocalTestUrl } from '../src/utils/test-database-safety'

const uuid = '340e5fac-9520-4f62-9395-ec6229bc5b65'
const dismissed = '7143be9a-ef17-4e5e-a7aa-03b49b53b7e1'
const baseline: InningsScoreState = {
  runs: 156,
  wickets: 4,
  legalBalls: 104,
  extras: { wides: 6, noBalls: 1, byes: 0, legByes: 3 },
}

function input(overrides: Record<string, unknown> = {}) {
  return normalizeDeliveryInput({
    matchKey: 'demo',
    inningsNumber: 2,
    idempotencyKey: uuid,
    batterRuns: 1,
    extraRuns: 0,
    extraType: null,
    isLegalDelivery: true,
    occurredAt: '2026-12-27T12:00:00.000Z',
    ...overrides,
  })
}

test('scores a legal ordinary delivery and increments legal balls', () => {
  const result = scoreDelivery(baseline, input(), 120, 201)
  assert.equal(result.innings.runs, 157)
  assert.equal(result.innings.legalBalls, 105)
  assert.equal(result.inningsComplete, false)
})

test('scores ordinary boundaries as batter runs', () => {
  const four = scoreDelivery(baseline, input({ batterRuns: 4 }), 120, 201)
  const six = scoreDelivery(baseline, input({ batterRuns: 6 }), 120, 201)
  assert.equal(four.innings.runs, 160)
  assert.equal(six.innings.runs, 162)
})

test('scores wides without a legal ball and preserves unknown extras', () => {
  const unknown: InningsScoreState = { ...baseline, extras: { wides: null, noBalls: null, byes: null, legByes: null } }
  const result = scoreDelivery(unknown, input({ batterRuns: 0, extraRuns: 2, extraType: 'wide', isLegalDelivery: false }), 120, 201)
  assert.equal(result.innings.runs, 158)
  assert.equal(result.innings.legalBalls, 104)
  assert.equal(result.innings.extras.wides, null)
})

test('adds known extra categories and supports no-ball batter runs', () => {
  const wide = scoreDelivery(baseline, input({ batterRuns: 0, extraRuns: 3, extraType: 'wide', isLegalDelivery: false }), 120, 201)
  assert.equal(wide.innings.extras.wides, 9)
  const noBall = scoreDelivery(baseline, input({ batterRuns: 4, extraRuns: 1, extraType: 'no_ball', isLegalDelivery: false }), 120, 201)
  assert.equal(noBall.innings.runs, 161)
  assert.equal(noBall.innings.extras.noBalls, 2)
  assert.equal(noBall.innings.legalBalls, 104)
  const byes = scoreDelivery(baseline, input({ batterRuns: 0, extraRuns: 2, extraType: 'bye' }), 120, 201)
  const legByes = scoreDelivery(baseline, input({ batterRuns: 0, extraRuns: 1, extraType: 'leg_bye' }), 120, 201)
  assert.equal(byes.innings.extras.byes, 2)
  assert.equal(legByes.innings.extras.legByes, 4)
})

test('counts a supported wicket and completes an all-out innings', () => {
  const result = scoreDelivery(
    { ...baseline, wickets: 9 },
    input({ batterRuns: 0, wicketType: 'caught', dismissedPlayerId: dismissed }),
    120,
    null,
  )
  assert.equal(result.innings.wickets, 10)
  assert.equal(result.inningsComplete, true)
})

test('marks legal-ball limit and chase completion', () => {
  const finalBall = scoreDelivery({ ...baseline, legalBalls: 119 }, input(), 120, null)
  assert.equal(finalBall.inningsComplete, true)
  const chased = scoreDelivery({ ...baseline, runs: 200 }, input(), 120, 201)
  assert.equal(chased.matchComplete, true)
})

test('uses event-attempt runs and result rules for a tie', () => {
  const result = limitedOversResult({ battingTeamName: 'India', bowlingTeamName: 'Australia', runs: 200, wickets: 10, targetRuns: 201 })
  assert.deepEqual(result, { winner: null, resultText: 'Match tied' })
  assert.equal(limitedOversResult({ battingTeamName: 'India', bowlingTeamName: 'Australia', runs: 201, wickets: 4, targetRuns: 201 }).winner, 'batting')
  assert.equal(limitedOversResult({ battingTeamName: 'India', bowlingTeamName: 'Australia', runs: 199, wickets: 10, targetRuns: 201 }).winner, 'bowling')
})

test('establishes initial event positions from baseline legal balls and advances across overs', () => {
  assert.deepEqual(nextEventPosition(104), { overNumber: 18, deliveryInOver: 3 })
  assert.deepEqual(nextEventPosition(104, { overNumber: 18, deliveryInOver: 3, isLegalDelivery: false }), { overNumber: 18, deliveryInOver: 4 })
  assert.deepEqual(nextEventPosition(108, { overNumber: 18, deliveryInOver: 8, isLegalDelivery: true }), { overNumber: 19, deliveryInOver: 1 })
})

test('rejects unsupported rare extras and incompatible combinations', () => {
  assert.throws(() => input({ extraType: 'penalty', extraRuns: 5, isLegalDelivery: true }), DeliveryInputError)
  assert.throws(() => input({ extraType: 'wide', extraRuns: 1, isLegalDelivery: true }), DeliveryInputError)
  assert.throws(() => input({ extraType: 'bye', extraRuns: 1, batterRuns: 1 }), DeliveryInputError)
  assert.throws(() => input({ extraType: 'no_ball', extraRuns: 2, isLegalDelivery: false }), DeliveryInputError)
  assert.throws(() => input({ wicketType: 'lbw', dismissedPlayerId: dismissed, extraType: 'no_ball', extraRuns: 1, isLegalDelivery: false }), DeliveryInputError)
  assert.throws(() => input({ wicketType: 'timed_out', dismissedPlayerId: dismissed }), DeliveryInputError)
  assert.throws(() => input({ wicketType: 'caught' }), DeliveryInputError)
})

test('rejects delivery after the legal-ball limit or with overflow', () => {
  assert.throws(() => scoreDelivery({ ...baseline, legalBalls: 120 }, input(), 120, 201), DeliveryInputError)
  assert.throws(() => scoreDelivery({ ...baseline, runs: 2_147_483_647 }, input(), 120, 201), DeliveryInputError)
})

test('integration database safety guard rejects remote and non-dedicated databases', () => {
  assert.throws(() => assertDedicatedLocalTestUrl('postgresql://user:pw@db.example.com/krikbuzz_delivery_test'), /loopback/)
  assert.throws(() => assertDedicatedLocalTestUrl('postgresql://user:pw@127.0.0.1/krikbuzz_test'), /dedicated/)
  assert.equal(assertDedicatedLocalTestUrl('postgresql://user:pw@127.0.0.1:5433/krikbuzz_delivery_test').hostname, '127.0.0.1')
})

test('idempotency equality treats pg NULL optional player values like normalized nulls', () => {
  const normalized = input()
  assert.equal(normalized.batterId, null)
  assert.equal(normalized.bowlerId, null)
  assert.equal(normalized.dismissedPlayerId, null)
  assert.equal(deliveryPayloadMatches({
    inningsNumber: 2,
    idempotencyKey: uuid.toUpperCase(),
    batterRuns: 1,
    extraRuns: 0,
    extraType: null,
    isLegalDelivery: true,
    batterId: null,
    bowlerId: null,
    wicketType: null,
    dismissedPlayerId: null,
    occurredAt: new Date(normalized.occurredAt),
  }, normalized), true)
})

test('idempotency equality canonicalizes equivalent timestamp representations', () => {
  const normalized = input({ occurredAt: '2026-12-27T07:00:00-05:00' })
  const stored = {
    inningsNumber: 2,
    idempotencyKey: uuid,
    batterRuns: 1,
    extraRuns: 0,
    extraType: null,
    isLegalDelivery: true,
    batterId: undefined,
    bowlerId: undefined,
    wicketType: null,
    dismissedPlayerId: undefined,
    occurredAt: '2026-12-27T12:00:00.000Z',
  }
  assert.equal(deliveryPayloadMatches(stored, normalized), true)
})

test('idempotency equality rejects changed scoring fields and changed occurrence times', () => {
  const normalized = input()
  const stored = {
    inningsNumber: normalized.inningsNumber,
    idempotencyKey: normalized.idempotencyKey,
    batterRuns: normalized.batterRuns,
    extraRuns: normalized.extraRuns,
    extraType: normalized.extraType,
    isLegalDelivery: normalized.isLegalDelivery,
    batterId: normalized.batterId,
    bowlerId: normalized.bowlerId,
    wicketType: normalized.wicketType,
    dismissedPlayerId: normalized.dismissedPlayerId,
    occurredAt: normalized.occurredAt,
  }
  assert.equal(deliveryPayloadMatches({ ...stored, batterRuns: 2 }, normalized), false)
  const differentTime = input({ occurredAt: '2026-12-27T12:00:01.000Z' })
  assert.equal(deliveryPayloadMatches(stored, differentTime), false)
})
