import { randomUUID } from 'node:crypto'
import type { DeliveryInput, ScoredExtraType, SupportedWicketType } from '../services/delivery-scoring'

export type SimulatedOutcome = 'dot' | 'single' | 'two' | 'three' | 'four' | 'six' | 'wicket' | 'wide' | 'no_ball' | 'bye' | 'leg_bye'

const WEIGHTS: ReadonlyArray<readonly [SimulatedOutcome, number]> = [
  ['dot', 30], ['single', 32], ['two', 10], ['three', 2], ['four', 12], ['six', 5],
  ['wicket', 5], ['wide', 2], ['no_ball', 1], ['bye', 0.5], ['leg_bye', 0.5],
]

export function chooseOutcome(random: () => number = Math.random, legalOnly = false): SimulatedOutcome {
  const sample = random()
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1) throw new RangeError('random source must return a value in [0, 1)')
  const choices = legalOnly ? WEIGHTS.filter(([outcome]) => outcome !== 'wide' && outcome !== 'no_ball') : WEIGHTS
  const total = choices.reduce((sum, [, weight]) => sum + weight, 0)
  const point = sample * total
  let cumulative = 0
  for (const [outcome, weight] of choices) {
    cumulative += weight
    if (point < cumulative) return outcome
  }
  return choices.at(-1)![0]
}

export function makeSimulatedDelivery(input: {
  matchKey: string
  inningsNumber: number
  batterId: string
  bowlerId: string
  occurredAt?: string
  idempotencyKey?: string
  random?: () => number
  forceLegal?: boolean
}): DeliveryInput {
  const outcome = chooseOutcome(input.random, input.forceLegal)
  let batterRuns = 0
  let extraRuns = 0
  let extraType: ScoredExtraType = null
  let isLegalDelivery = true
  let wicketType: SupportedWicketType | null = null
  let dismissedPlayerId: string | null = null
  switch (outcome) {
    case 'single': batterRuns = 1; break
    case 'two': batterRuns = 2; break
    case 'three': batterRuns = 3; break
    case 'four': batterRuns = 4; break
    case 'six': batterRuns = 6; break
    case 'wicket': wicketType = 'caught'; dismissedPlayerId = input.batterId; break
    case 'wide': extraRuns = 1; extraType = 'wide'; isLegalDelivery = false; break
    case 'no_ball': extraRuns = 1; extraType = 'no_ball'; isLegalDelivery = false; break
    case 'bye': extraRuns = 1; extraType = 'bye'; break
    case 'leg_bye': extraRuns = 1; extraType = 'leg_bye'; break
    case 'dot': break
  }
  return {
    matchKey: input.matchKey,
    inningsNumber: input.inningsNumber,
    idempotencyKey: input.idempotencyKey ?? randomUUID(),
    batterRuns,
    extraRuns,
    extraType,
    isLegalDelivery,
    batterId: input.batterId,
    bowlerId: input.bowlerId,
    wicketType,
    dismissedPlayerId,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
  }
}

export function countConsecutiveIllegal(legal: boolean, previousCount: number): number {
  if (!legal) return previousCount + 1
  return 0
}
