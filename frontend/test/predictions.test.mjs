import assert from 'node:assert/strict'
import test from 'node:test'
import { isLeaderboardResponse, isPredictionCurrentResponse, isPredictionHistoryResponse, isSubmitPredictionResponse } from '../lib/predictions/contracts.ts'
import { allowBackendRoute, backendPathForRequest, isTrustedSameOriginMutation, parsePredictionSubmission } from '../lib/server/api-allowlist.ts'
import { historyRetryDelayMs } from '../lib/predictions/history-retry.ts'
import { predictionLifecycleChange } from '../lib/realtime/prediction-lifecycle.ts'
import { PredictionReconciliationBatch } from '../lib/realtime/prediction-reconciliation.ts'
import { canSubmitPrediction, predictionConflictMessage, predictionHistoryCacheKey, predictionHistoryLabel, predictionRoundLabel, selectionForTarget, targetKey } from '../lib/predictions/presentation.ts'

const stamp = '2026-12-24T12:00:00.000Z'
const current = { matchKey: 'demo', dataKind: 'simulated', opportunity: { innings: 2, over: 4, buckets: ['0-5', '6-10', '11+'], status: 'open', existingPrediction: null, settlement: null } }
const historyItem = { matchKey: 'demo', innings: 2, over: 4, bucket: '6-10', status: 'settled', roundStatus: 'settled', result: 'exact', awardedPoints: 10, actualRuns: 8, actualBucket: '6-10', createdAt: stamp, settledAt: stamp }
const ball = (overrides = {}) => ({ sequence: 9, inningsNumber: 1, overNumber: 5, deliveryInOver: 1, batterRuns: 0, extraRuns: 1, extraType: 'wide', isLegalDelivery: false, batter: null, bowler: null, wicketType: null, dismissedPlayer: null, occurredAt: stamp, scoreAfterDelivery: { runs: 51, wickets: 2, legalBalls: 30, extras: { wides: 3, noBalls: 0, byes: 0, legByes: 0 } }, ...overrides })

test('prediction DTO validators accept actual response shapes and reject malformed or cross-match payloads', () => {
  assert.equal(isPredictionCurrentResponse(current, 'demo'), true)
  assert.equal(isPredictionCurrentResponse(current, 'another-match'), false)
  assert.equal(isPredictionCurrentResponse({ ...current, opportunity: { ...current.opportunity, buckets: ['0-5', '6-10'] } }), false)
  const submitted = { matchKey: 'demo', prediction: { innings: 2, over: 4, bucket: '6-10', status: 'pending' } }
  assert.equal(isSubmitPredictionResponse(submitted, 'demo', { innings: 2, over: 4, bucket: '6-10' }), true)
  assert.equal(isSubmitPredictionResponse(submitted, 'demo', { innings: 2, over: 5, bucket: '6-10' }), false)
  assert.equal(isPredictionHistoryResponse({ predictions: [historyItem], limit: 20, offset: 0 }), true)
})

test('leaderboard validation preserves competition ranks including ties and accepts empty pages', () => {
  const entry = { displayName: 'Fan', points: 10, settledPredictions: 1, exactPredictions: 1, adjacentPredictions: 0 }
  const response = { scope: { type: 'global' }, entries: [{ ...entry, rank: 1 }, { ...entry, displayName: 'Another', rank: 1 }, { ...entry, displayName: 'Third', rank: 3 }], limit: 25, offset: 0 }
  assert.equal(isLeaderboardResponse(response), true)
  assert.deepEqual(response.entries.map((item) => item.rank), [1, 1, 3])
  assert.equal(isLeaderboardResponse({ scope: { type: 'global' }, entries: [], limit: 25, offset: 0 }), true)
})

test('guest cannot submit; an authenticated user can submit only an open, selected, idle target', () => {
  const input = { userId: null, matchStatus: 'live', formatSupported: true, roundStatus: 'open', hasRecordedPick: false, busy: false, selected: true }
  assert.equal(canSubmitPrediction(input), false)
  assert.equal(canSubmitPrediction({ ...input, userId: 'user-1' }), true)
  assert.equal(canSubmitPrediction({ ...input, userId: 'user-1', busy: true }), false)
  assert.equal(canSubmitPrediction({ ...input, userId: 'user-1', roundStatus: 'locked' }), false)
})

test('target keys isolate selection and private history cache by account', () => {
  assert.equal(targetKey('demo', 2, 4), 'demo:2:4')
  const pick = { targetKey: 'demo:2:4', bucket: '6-10' }
  assert.equal(selectionForTarget(pick, 'demo:2:4'), pick)
  assert.equal(selectionForTarget(pick, 'demo:2:5'), null)
  assert.notDeepEqual(predictionHistoryCacheKey('account-a', 20, 0), predictionHistoryCacheKey('account-b', 20, 0))
  assert.equal(predictionHistoryCacheKey(null, 20, 0), null)
})

test('duplicate and late conflict copy are distinct and keep no false success state', () => {
  assert.equal(predictionConflictMessage('A prediction already exists for this round'), 'duplicate')
  assert.equal(predictionConflictMessage('Prediction target is stale or ineligible'), 'stale')
  assert.equal(isSubmitPredictionResponse({ matchKey: 'demo', prediction: { innings: 2, over: 4, bucket: '6-10', status: 'pending' } }, 'demo', { innings: 2, over: 4, bucket: '6-10' }), true)
})

test('first wide and no-ball attempts mark the target lifecycle without waiting for a legal ball', () => {
  const match = { status: 'live', lastSequence: 8, innings: [{ number: 1, targetRuns: null, oversLimit: 20 }] }
  assert.deepEqual(predictionLifecycleChange(ball({ extraType: 'wide', isLegalDelivery: false }), match), { opportunity: true, settlement: false })
  assert.deepEqual(predictionLifecycleChange(ball({ extraType: 'no_ball', isLegalDelivery: false }), match), { opportunity: true, settlement: false })
  assert.deepEqual(predictionLifecycleChange(ball({ deliveryInOver: 2, isLegalDelivery: true, scoreAfterDelivery: { runs: 52, wickets: 2, legalBalls: 31, extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 } } }), match), { opportunity: false, settlement: false })
  assert.deepEqual(predictionLifecycleChange(ball({ deliveryInOver: 2, isLegalDelivery: true, scoreAfterDelivery: { runs: 55, wickets: 2, legalBalls: 36, extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 } } }), match), { opportunity: true, settlement: true })
})

test('relevant lifecycle changes coalesce and ordinary delivery events schedule no refresh', async () => {
  const observed = []
  const batch = new PredictionReconciliationBatch((change) => observed.push(change), 10)
  batch.add({ opportunity: false, settlement: false })
  assert.equal(observed.length, 0)
  batch.add({ opportunity: true, settlement: false })
  batch.add({ opportunity: false, settlement: true })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(observed, [{ opportunity: true, settlement: true }])
  batch.dispose()
})

test('pending, locked, settled and voided labels are explicit; voided gets no points', () => {
  assert.equal(predictionRoundLabel({ bucket: '0-5', status: 'pending', roundStatus: 'open', result: null, awardedPoints: null, createdAt: stamp, settledAt: null }), 'Accepted · pending over start')
  assert.equal(predictionRoundLabel({ bucket: '0-5', status: 'pending', roundStatus: 'locked', result: null, awardedPoints: null, createdAt: stamp, settledAt: null }), 'Locked · awaiting settlement')
  assert.equal(predictionRoundLabel({ bucket: '6-10', status: 'settled', roundStatus: 'settled', result: 'adjacent', awardedPoints: 3, createdAt: stamp, settledAt: stamp }), 'Settled · adjacent · 3 points')
  assert.equal(predictionHistoryLabel({ ...historyItem, status: 'voided', roundStatus: 'voided', result: null, awardedPoints: 0, actualRuns: null, actualBucket: null }), 'Voided · no points awarded')
})

test('allowlist accepts only prediction reads and submission; request body is strict', () => {
  const historyRoute = allowBackendRoute('GET', ['predictions', 'me'])
  assert.deepEqual(historyRoute, { path: '/api/predictions/me', auth: 'required', method: 'GET' })
  assert.equal(backendPathForRequest(historyRoute, '?limit=20&offset=0'), '/api/predictions/me?limit=20&offset=0')
  assert.equal(allowBackendRoute('GET', ['matches', 'demo', 'predictions', 'current'])?.auth, 'optional')
  assert.equal(allowBackendRoute('POST', ['matches', 'demo', 'predictions'])?.auth, 'required')
  assert.equal(allowBackendRoute('POST', ['matches', 'demo', 'leaderboard']), null)
  assert.deepEqual(parsePredictionSubmission({ innings: 1, over: 5, bucket: '6-10' }), { innings: 1, over: 5, bucket: '6-10' })
  assert.equal(parsePredictionSubmission({ innings: 1, over: 5, bucket: '6-10', userId: 'attacker' }), null)
})

test('history retries only transient errors with a bounded exponential delay', () => {
  assert.equal(historyRetryDelayMs(404, 1), null)
  assert.equal(historyRetryDelayMs(400, 2), null)
  assert.equal(historyRetryDelayMs(403, 1), null)
  assert.equal(historyRetryDelayMs(409, 1), null)
  assert.equal(historyRetryDelayMs(0, 1), 1_000)
  assert.equal(historyRetryDelayMs(503, 2), 2_000)
  assert.equal(historyRetryDelayMs(500, 3), 4_000)
  assert.equal(historyRetryDelayMs(429, 1, '12'), 12_000)
  assert.equal(historyRetryDelayMs(429, 1, '120'), 30_000)
  assert.equal(historyRetryDelayMs(500, 4), null)
})

test('prediction mutation adapter rejects missing or cross-origin Origin headers', () => {
  assert.equal(isTrustedSameOriginMutation(new Request('https://krikbuzz.test/api/x', { method: 'POST', headers: { origin: 'https://krikbuzz.test' } })), true)
  assert.equal(isTrustedSameOriginMutation(new Request('https://krikbuzz.test/api/x', { method: 'POST', headers: { origin: 'https://evil.test' } })), false)
  assert.equal(isTrustedSameOriginMutation(new Request('https://krikbuzz.test/api/x', { method: 'POST' })), false)
})
