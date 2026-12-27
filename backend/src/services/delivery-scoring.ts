const MAX_POSTGRES_INTEGER = 2_147_483_647
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ScoredExtraType = 'wide' | 'no_ball' | 'bye' | 'leg_bye' | null
export type SupportedWicketType = 'bowled' | 'caught' | 'lbw' | 'stumped' | 'hit_wicket' | 'run_out'

export interface DeliveryInput {
  matchKey: string
  inningsNumber: number
  idempotencyKey: string
  batterRuns: number
  extraRuns: number
  extraType: ScoredExtraType
  isLegalDelivery: boolean
  batterId: string | null
  bowlerId: string | null
  wicketType: SupportedWicketType | null
  dismissedPlayerId: string | null
  occurredAt: string
}

export interface StoredDeliveryPayload {
  inningsNumber: number
  idempotencyKey: string
  batterRuns: number
  extraRuns: number
  extraType: string | null
  isLegalDelivery: boolean
  batterId?: string | null
  bowlerId?: string | null
  wicketType: string | null
  dismissedPlayerId?: string | null
  occurredAt: Date | string
}

export interface InningsScoreState {
  runs: number
  wickets: number
  legalBalls: number
  extras: {
    wides: number | null
    noBalls: number | null
    byes: number | null
    legByes: number | null
  }
}

export interface PreviousEventPosition {
  overNumber: number
  deliveryInOver: number
  isLegalDelivery: boolean
}

export class DeliveryInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DeliveryInputError'
  }
}

function canonicalOptionalUuid(value: string | null | undefined): string | null {
  return value?.toLowerCase() ?? null
}

function canonicalTimestamp(value: Date | string): string | null {
  const timestamp = value instanceof Date ? value : new Date(value)
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null
}

/** Compare normalized input with pg row values without conflating NULL and undefined. */
export function deliveryPayloadMatches(stored: StoredDeliveryPayload, input: DeliveryInput): boolean {
  return Number(stored.inningsNumber) === input.inningsNumber &&
    stored.idempotencyKey.toLowerCase() === input.idempotencyKey &&
    Number(stored.batterRuns) === input.batterRuns &&
    Number(stored.extraRuns) === input.extraRuns &&
    stored.extraType === input.extraType &&
    stored.isLegalDelivery === input.isLegalDelivery &&
    canonicalOptionalUuid(stored.batterId) === input.batterId &&
    canonicalOptionalUuid(stored.bowlerId) === input.bowlerId &&
    stored.wicketType === input.wicketType &&
    canonicalOptionalUuid(stored.dismissedPlayerId) === input.dismissedPlayerId &&
    canonicalTimestamp(stored.occurredAt) === input.occurredAt
}

export function normalizeDeliveryInput(value: unknown): DeliveryInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DeliveryInputError('Delivery input must be an object')
  const input = value as Record<string, unknown>
  const allowedFields = new Set([
    'matchKey', 'inningsNumber', 'idempotencyKey', 'batterRuns', 'extraRuns', 'extraType',
    'isLegalDelivery', 'batterId', 'bowlerId', 'wicketType', 'dismissedPlayerId', 'occurredAt',
  ])
  if (Object.keys(input).some((field) => !allowedFields.has(field))) throw new DeliveryInputError('Delivery input contains an unsupported field')
  const matchKey = typeof input.matchKey === 'string' ? input.matchKey.trim() : ''
  if (!matchKey || matchKey.length > 200) throw new DeliveryInputError('matchKey is invalid')
  if (!Number.isSafeInteger(input.inningsNumber) || Number(input.inningsNumber) < 1 || Number(input.inningsNumber) > 32767) {
    throw new DeliveryInputError('inningsNumber must be a positive small integer')
  }
  const idempotencyKey = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.toLowerCase() : ''
  if (!UUID_PATTERN.test(idempotencyKey)) throw new DeliveryInputError('idempotencyKey must be a UUID')
  const batterRuns = input.batterRuns
  const extraRuns = input.extraRuns
  if (!Number.isSafeInteger(batterRuns) || Number(batterRuns) < 0 || Number(batterRuns) > 6) {
    throw new DeliveryInputError('batterRuns must be an integer from 0 through 6')
  }
  if (!Number.isSafeInteger(extraRuns) || Number(extraRuns) < 0 || Number(extraRuns) > 32767) {
    throw new DeliveryInputError('extraRuns must be a nonnegative small integer')
  }
  if (typeof input.isLegalDelivery !== 'boolean') throw new DeliveryInputError('isLegalDelivery must be boolean')

  const rawExtraType = input.extraType === undefined ? null : input.extraType
  if (rawExtraType !== null && typeof rawExtraType !== 'string') throw new DeliveryInputError('extraType is invalid')
  const extraType = rawExtraType === null ? null : rawExtraType.toLowerCase()
  if (extraType === 'penalty') throw new DeliveryInputError('Penalty extras are not supported by this scoring model')
  if (extraType !== null && !['wide', 'no_ball', 'bye', 'leg_bye'].includes(extraType)) {
    throw new DeliveryInputError('extraType is unsupported')
  }

  const rawWicketType = input.wicketType === undefined ? null : input.wicketType
  if (rawWicketType !== null && typeof rawWicketType !== 'string') throw new DeliveryInputError('wicketType is invalid')
  const wicketType = rawWicketType === null ? null : rawWicketType.toLowerCase()
  if (wicketType !== null && !['bowled', 'caught', 'lbw', 'stumped', 'hit_wicket', 'run_out'].includes(wicketType)) {
    throw new DeliveryInputError('wicketType is unsupported')
  }

  const normalizeOptionalUuid = (field: string): string | null => {
    const raw = input[field]
    if (raw === undefined || raw === null) return null
    if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) throw new DeliveryInputError(`${field} must be a UUID when provided`)
    return raw.toLowerCase()
  }
  const batterId = normalizeOptionalUuid('batterId')
  const bowlerId = normalizeOptionalUuid('bowlerId')
  const dismissedPlayerId = normalizeOptionalUuid('dismissedPlayerId')
  if ((wicketType === null) !== (dismissedPlayerId === null)) {
    throw new DeliveryInputError('wicketType and dismissedPlayerId must be provided together')
  }

  if (typeof input.occurredAt !== 'string' || input.occurredAt.length > 64 || !Number.isFinite(Date.parse(input.occurredAt))) {
    throw new DeliveryInputError('occurredAt must be a valid timestamp')
  }

  const normalized: DeliveryInput = {
    matchKey,
    inningsNumber: Number(input.inningsNumber),
    idempotencyKey,
    batterRuns: Number(batterRuns),
    extraRuns: Number(extraRuns),
    extraType: extraType as ScoredExtraType,
    isLegalDelivery: input.isLegalDelivery,
    batterId,
    bowlerId,
    wicketType: wicketType as SupportedWicketType | null,
    dismissedPlayerId,
    occurredAt: new Date(input.occurredAt).toISOString(),
  }
  validateDeliveryCombination(normalized)
  return normalized
}

function validateDeliveryCombination(input: DeliveryInput): void {
  if (input.extraType === null) {
    if (input.extraRuns !== 0 || !input.isLegalDelivery) throw new DeliveryInputError('A delivery without extras must be legal and have zero extra runs')
  } else if (input.extraType === 'wide') {
    if (input.extraRuns < 1 || input.batterRuns !== 0 || input.isLegalDelivery) {
      throw new DeliveryInputError('Wides require positive extra runs, zero batter runs and an illegal-delivery flag')
    }
  } else if (input.extraType === 'no_ball') {
    if (input.extraRuns !== 1 || input.isLegalDelivery) {
      throw new DeliveryInputError('A no-ball requires exactly one no-ball extra run and an illegal-delivery flag')
    }
  } else if (input.extraType === 'bye' || input.extraType === 'leg_bye') {
    if (input.extraRuns < 1 || input.batterRuns !== 0 || !input.isLegalDelivery) {
      throw new DeliveryInputError('Byes and leg-byes require positive extras, zero batter runs and a legal-delivery flag')
    }
  }

  if (input.wicketType && input.extraType === 'wide' && !['run_out', 'stumped'].includes(input.wicketType)) {
    throw new DeliveryInputError('Only run out or stumped dismissals are supported on a wide')
  }
  if (input.wicketType && input.extraType === 'no_ball' && input.wicketType !== 'run_out') {
    throw new DeliveryInputError('Only run out dismissals are supported on a no-ball')
  }
}

function checkedAdd(current: number, increment: number, name: string): number {
  const next = current + increment
  if (!Number.isSafeInteger(next) || next > MAX_POSTGRES_INTEGER) throw new DeliveryInputError(`${name} exceeds the supported integer range`)
  return next
}

function addKnownExtra(current: number | null, increment: number): number | null {
  return current === null ? null : checkedAdd(current, increment, 'extras total')
}

export function scoreDelivery(
  current: InningsScoreState,
  input: DeliveryInput,
  legalBallLimit: number,
  targetRuns: number | null,
): { innings: InningsScoreState; inningsComplete: boolean; matchComplete: boolean } {
  validateDeliveryCombination(input)
  if (!Number.isSafeInteger(legalBallLimit) || legalBallLimit < 1 || legalBallLimit > Math.floor(MAX_POSTGRES_INTEGER / 6)) {
    throw new DeliveryInputError('A valid legal-ball limit is required')
  }
  if (current.wickets >= 10) throw new DeliveryInputError('The innings is already all out')
  if (current.legalBalls >= legalBallLimit) throw new DeliveryInputError('The innings legal-ball limit has already been reached')
  const runs = checkedAdd(current.runs, input.batterRuns + input.extraRuns, 'innings runs')
  const wickets = current.wickets + (input.wicketType ? 1 : 0)
  if (wickets > 10) throw new DeliveryInputError('An innings cannot exceed ten wickets')
  const legalBalls = current.legalBalls + (input.isLegalDelivery ? 1 : 0)
  if (legalBalls > legalBallLimit) throw new DeliveryInputError('Delivery would exceed the innings legal-ball limit')
  const extras = {
    wides: addKnownExtra(current.extras.wides, input.extraType === 'wide' ? input.extraRuns : 0),
    noBalls: addKnownExtra(current.extras.noBalls, input.extraType === 'no_ball' ? input.extraRuns : 0),
    byes: addKnownExtra(current.extras.byes, input.extraType === 'bye' ? input.extraRuns : 0),
    legByes: addKnownExtra(current.extras.legByes, input.extraType === 'leg_bye' ? input.extraRuns : 0),
  }
  const innings = { runs, wickets, legalBalls, extras }
  const inningsComplete = wickets === 10 || legalBalls === legalBallLimit
  const matchComplete = targetRuns !== null && runs >= targetRuns
  return { innings, inningsComplete, matchComplete }
}

export function limitedOversResult(input: {
  battingTeamName: string
  bowlingTeamName: string
  runs: number
  wickets: number
  targetRuns: number
}): { winner: 'batting' | 'bowling' | null; resultText: string } {
  if (input.runs >= input.targetRuns) {
    const wicketsRemaining = Math.max(0, 10 - input.wickets)
    return {
      winner: 'batting',
      resultText: wicketsRemaining > 0
        ? `${input.battingTeamName} won by ${wicketsRemaining} wicket${wicketsRemaining === 1 ? '' : 's'}`
        : `${input.battingTeamName} won by reaching the target`,
    }
  }
  if (input.runs === input.targetRuns - 1) return { winner: null, resultText: 'Match tied' }
  return {
    winner: 'bowling',
    resultText: `${input.bowlingTeamName} won by ${input.targetRuns - 1 - input.runs} run${input.targetRuns - 1 - input.runs === 1 ? '' : 's'}`,
  }
}

export function nextEventPosition(legalBallsBefore: number, previous?: PreviousEventPosition): { overNumber: number; deliveryInOver: number } {
  if (!Number.isSafeInteger(legalBallsBefore) || legalBallsBefore < 0) throw new DeliveryInputError('legalBallsBefore must be nonnegative')
  if (!previous) {
    return { overNumber: Math.floor(legalBallsBefore / 6) + 1, deliveryInOver: (legalBallsBefore % 6) + 1 }
  }
  if (!Number.isSafeInteger(previous.overNumber) || !Number.isSafeInteger(previous.deliveryInOver) || previous.overNumber < 1 || previous.deliveryInOver < 1) {
    throw new DeliveryInputError('Previous delivery event position is invalid')
  }
  if (previous.isLegalDelivery && legalBallsBefore % 6 === 0) {
    return { overNumber: previous.overNumber + 1, deliveryInOver: 1 }
  }
  return { overNumber: previous.overNumber, deliveryInOver: previous.deliveryInOver + 1 }
}
