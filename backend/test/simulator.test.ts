import assert from 'node:assert/strict'
import test from 'node:test'
import { loadSimulatorConfig } from '../src/simulator/config'
import { NonOverlappingTick } from '../src/simulator/non-overlapping-tick'
import { chooseOutcome, makeSimulatedDelivery } from '../src/simulator/outcomes'
import { advanceSimulatorPlayerState } from '../src/simulator/player-state'
import { SerialOperationQueue } from '../src/simulator/serial-operation-queue'
import { normalizeDeliveryInput } from '../src/services/delivery-scoring'

const batter = '7b3f8f11-cfe1-42b9-beb6-8592c5d9a57b'
const bowler = 'eb208f18-3377-4ba4-aef5-f56b5021cd64'

test('simulator outcome weights use deterministic probability boundaries', () => {
  const cases: Array<[number, string]> = [
    [0, 'dot'], [0.2999, 'dot'], [0.30, 'single'], [0.6199, 'single'], [0.62, 'two'],
    [0.72, 'three'], [0.74, 'four'], [0.86, 'six'], [0.91, 'wicket'], [0.96, 'wide'],
    [0.98, 'no_ball'], [0.99, 'bye'], [0.995, 'leg_bye'],
  ]
  for (const [sample, expected] of cases) assert.equal(chooseOutcome(() => sample), expected)
  assert.throws(() => chooseOutcome(() => 1), /\[0, 1\)/)
  assert.throws(() => chooseOutcome(() => Number.NaN), /\[0, 1\)/)
})

test('simulator creates valid legal, illegal and wicket scoring payloads', () => {
  const common = { matchKey: 'demo', inningsNumber: 2, batterId: batter, bowlerId: bowler, occurredAt: '2026-12-27T12:00:00.000Z' }
  const wide = makeSimulatedDelivery({ ...common, random: () => 0.97 })
  const noBall = makeSimulatedDelivery({ ...common, random: () => 0.985 })
  const wicket = makeSimulatedDelivery({ ...common, random: () => 0.92 })
  assert.equal(wide.isLegalDelivery, false); assert.equal(wide.extraType, 'wide')
  assert.equal(noBall.isLegalDelivery, false); assert.equal(noBall.extraType, 'no_ball')
  assert.equal(wicket.wicketType, 'caught'); assert.equal(wicket.dismissedPlayerId, batter)
  for (const event of [wide, noBall, wicket]) assert.equal(normalizeDeliveryInput(event).matchKey, 'demo')
})

test('forced legal event ends an illegal streak and retry fields remain stable', () => {
  const input = { matchKey: 'demo', inningsNumber: 2, batterId: batter, bowlerId: bowler,
    occurredAt: '2026-12-27T12:00:00.000Z', idempotencyKey: '37ee24ad-36ae-4448-8ce7-43b91056796e', random: () => 0.999,
    forceLegal: true }
  const first = makeSimulatedDelivery(input)
  const retry = makeSimulatedDelivery(input)
  assert.equal(first.isLegalDelivery, true)
  assert.deepEqual(retry, first)
})

test('simulator defaults disabled and validates bounded cadence settings', () => {
  assert.deepEqual(loadSimulatorConfig({}), {
    enabled: false, deliveryIntervalMs: 2_000, inningsBreakMs: 3_000, matchBreakMs: 5_000, maxConsecutiveIllegal: 4,
  })
  assert.equal(loadSimulatorConfig({ SIMULATOR_ENABLED: 'true', SIMULATOR_DELIVERY_INTERVAL_MS: '250' }).enabled, true)
  assert.throws(() => loadSimulatorConfig({ SIMULATOR_DELIVERY_INTERVAL_MS: '20' }), /between/)
})

test('simulator tick gate prevents overlapping asynchronous work', async () => {
  const gate = new NonOverlappingTick()
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const first = gate.run(async () => pending)
  assert.equal(gate.isRunning, true)
  assert.equal(await gate.run(async () => undefined), false)
  release()
  assert.equal(await first, true)
  assert.equal(gate.isRunning, false)
})

test('lifecycle command queue serializes stop, start and step operations', async () => {
  const queue = new SerialOperationQueue()
  const trace: string[] = []
  let releaseStop!: () => void
  const stopBarrier = new Promise<void>((resolve) => { releaseStop = resolve })
  const stop = queue.run(async () => { trace.push('stop-start'); await stopBarrier; trace.push('stop-end') })
  const start = queue.run(async () => { trace.push('start') })
  const step = queue.run(async () => { trace.push('step') })
  await Promise.resolve()
  assert.deepEqual(trace, ['stop-start'])
  releaseStop()
  await Promise.all([stop, start, step])
  assert.deepEqual(trace, ['stop-start', 'stop-end', 'start', 'step'])
})

test('player selection replaces a dismissed batter and rotates ends and bowlers at over boundaries', () => {
  const state = {
    striker_id: batter, non_striker_id: 'cfe481dc-6a1e-433e-a22d-df4df55ea5b6',
    current_bowler_id: bowler, next_batter_number: 3, next_bowler_number: 2,
    dismissed_player_ids: [], reduced_fidelity: false, consecutive_illegal: 0,
  }
  const lineup = [batter, state.non_striker_id, '37ee24ad-36ae-4448-8ce7-43b91056796e']
  const bowlers = [bowler, 'a157e990-02da-4a0d-9361-e024d613b1b0']
  const wicket = advanceSimulatorPlayerState(state, {
    batterRuns: 0, extraRuns: 0, extraType: null, isLegalDelivery: true, wicketType: 'caught',
  }, { wickets: 0, legalBalls: 5 }, lineup, bowlers)
  assert.equal(wicket.non_striker_id, lineup[2])
  assert.deepEqual(wicket.dismissed_player_ids, [batter])
  assert.equal(wicket.striker_id === wicket.non_striker_id, false)
  assert.equal(wicket.current_bowler_id, bowlers[1])
  assert.equal(wicket.next_batter_number, 4)
  const lastWicket = advanceSimulatorPlayerState({ ...state, next_batter_number: 12 }, {
    batterRuns: 0, extraRuns: 0, extraType: null, isLegalDelivery: true, wicketType: 'caught',
  }, { wickets: 9, legalBalls: 20 }, lineup, bowlers)
  assert.equal(lastWicket.next_batter_number, 12)
})
