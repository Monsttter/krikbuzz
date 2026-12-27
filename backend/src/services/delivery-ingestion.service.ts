import type { PoolClient, QueryResultRow } from 'pg'
import { pool } from '../config/database'
import { ApiError } from '../errors/api-error'
import { commitThenNotify } from '../realtime/committed-delivery-bus'
import { applyCommittedDeliveryToPredictions } from './prediction.service'
import {
  DeliveryInputError,
  deliveryPayloadMatches,
  limitedOversResult,
  normalizeDeliveryInput,
  nextEventPosition,
  scoreDelivery,
  type DeliveryInput,
  type InningsScoreState,
} from './delivery-scoring'

const MAX_INT8 = 9_223_372_036_854_775_807n

export class DeliveryConflictError extends ApiError {
  constructor(message = 'Idempotency key was already used for a different delivery') {
    super(409, message)
    this.name = 'DeliveryConflictError'
  }
}

interface LockedMatch extends QueryResultRow {
  id: string
  external_key: string
  status: string
  format: string
  total_overs: number | null
  active_innings_number: number | null
  last_delivery_sequence: string
  team_a_id: string
  team_a_name: string
  team_b_id: string
  team_b_name: string
}

interface LockedInnings extends QueryResultRow {
  id: string
  innings_number: number
  batting_team_id: string
  batting_team_code: string
  batting_team_name: string
  bowling_team_id: string
  bowling_team_name: string
  runs: number
  wickets: number
  legal_balls_bowled: number
  target_runs: number | null
  overs_limit: number | null
  extras_wides: number | null
  extras_no_balls: number | null
  extras_byes: number | null
  extras_leg_byes: number | null
  is_complete: boolean
}

interface PersistedDelivery extends QueryResultRow {
  id: string
  innings_id: string
  innings_number: number
  sequence_no: string
  idempotency_key: string
  over_number: number
  delivery_in_over: number
  batter_runs: number
  extra_runs: number
  extra_type: string | null
  is_legal_delivery: boolean
  batter_id: string | null
  bowler_id: string | null
  wicket_type: string | null
  dismissed_player_id: string | null
  occurred_at: Date
  innings_runs_after: number | null
  innings_wickets_after: number | null
  legal_balls_after: number | null
  extras_wides_after: number | null
  extras_no_balls_after: number | null
  extras_byes_after: number | null
  extras_leg_byes_after: number | null
}

export interface IngestDeliveryResult {
  duplicate: boolean
  matchId: string
  delivery: {
    sequence: number
    inningsNumber: number
    overNumber: number
    deliveryInOver: number
    idempotencyKey: string
    batterRuns: number
    extraRuns: number
    extraType: string | null
    isLegalDelivery: boolean
    batterId: string | null
    bowlerId: string | null
    wicketType: string | null
    dismissedPlayerId: string | null
    occurredAt: string
    scoreAfterDelivery: InningsScoreState | null
  }
  currentMatchState: {
    status: string
    activeInningsNumber: number | null
    winnerTeamCode: string | null
    result: string | null
    activeInnings: (InningsScoreState & { number: number }) | null
  }
}

function asSafeSequence(value: string): number {
  const sequence = BigInt(value)
  if (sequence > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Delivery sequence exceeds the supported response range')
  return Number(sequence)
}

function stateFromInnings(row: Pick<LockedInnings,
  'runs' | 'wickets' | 'legal_balls_bowled' | 'extras_wides' | 'extras_no_balls' | 'extras_byes' | 'extras_leg_byes'
>): InningsScoreState {
  return {
    runs: Number(row.runs),
    wickets: Number(row.wickets),
    legalBalls: Number(row.legal_balls_bowled),
    extras: {
      wides: row.extras_wides === null ? null : Number(row.extras_wides),
      noBalls: row.extras_no_balls === null ? null : Number(row.extras_no_balls),
      byes: row.extras_byes === null ? null : Number(row.extras_byes),
      legByes: row.extras_leg_byes === null ? null : Number(row.extras_leg_byes),
    },
  }
}

function stateFromDelivery(row: PersistedDelivery): InningsScoreState | null {
  if (row.innings_runs_after === null || row.innings_wickets_after === null || row.legal_balls_after === null) {
    return null
  }
  return {
    runs: row.innings_runs_after,
    wickets: row.innings_wickets_after,
    legalBalls: row.legal_balls_after,
    extras: {
      wides: row.extras_wides_after,
      noBalls: row.extras_no_balls_after,
      byes: row.extras_byes_after,
      legByes: row.extras_leg_byes_after,
    },
  }
}

function mapDelivery(row: PersistedDelivery): IngestDeliveryResult['delivery'] {
  return {
    sequence: asSafeSequence(row.sequence_no),
    inningsNumber: Number(row.innings_number),
    overNumber: Number(row.over_number),
    deliveryInOver: Number(row.delivery_in_over),
    idempotencyKey: row.idempotency_key,
    batterRuns: Number(row.batter_runs),
    extraRuns: Number(row.extra_runs),
    extraType: row.extra_type,
    isLegalDelivery: row.is_legal_delivery,
    batterId: row.batter_id,
    bowlerId: row.bowler_id,
    wicketType: row.wicket_type,
    dismissedPlayerId: row.dismissed_player_id,
    occurredAt: row.occurred_at.toISOString(),
    scoreAfterDelivery: stateFromDelivery(row),
  }
}

async function lockMatch(client: PoolClient, key: string): Promise<LockedMatch> {
  const result = await client.query<LockedMatch>(
    `SELECT m.id, m.external_key, m.status, m.format, m.total_overs,
            m.active_innings_number, m.last_delivery_sequence::text,
            m.team_a_id, ta.name AS team_a_name, m.team_b_id, tb.name AS team_b_name
       FROM matches m
       JOIN teams ta ON ta.id = m.team_a_id
       JOIN teams tb ON tb.id = m.team_b_id
      WHERE m.external_key = $1
      FOR UPDATE OF m`,
    [key],
  )
  const match = result.rows[0]
  if (!match) throw new ApiError(404, 'Match not found')
  return match
}

async function findDuplicate(client: PoolClient, matchId: string, idempotencyKey: string): Promise<PersistedDelivery | null> {
  const result = await client.query<PersistedDelivery>(
    `SELECT d.*, i.innings_number
       FROM deliveries d
       JOIN innings i ON i.id = d.innings_id AND i.match_id = d.match_id
      WHERE d.match_id = $1 AND d.idempotency_key = $2`,
    [matchId, idempotencyKey],
  )
  return result.rows[0] ?? null
}

async function lockInnings(client: PoolClient, matchId: string, number: number): Promise<LockedInnings> {
  const result = await client.query<LockedInnings>(
    `SELECT i.id, i.innings_number, i.batting_team_id, batting.code AS batting_team_code,
            batting.name AS batting_team_name, i.bowling_team_id, bowling.name AS bowling_team_name,
            i.runs, i.wickets, i.legal_balls_bowled, i.target_runs, i.overs_limit,
            i.extras_wides, i.extras_no_balls, i.extras_byes, i.extras_leg_byes, i.is_complete
       FROM innings i
       JOIN teams batting ON batting.id = i.batting_team_id
       JOIN teams bowling ON bowling.id = i.bowling_team_id
      WHERE i.match_id = $1 AND i.innings_number = $2
      FOR UPDATE OF i`,
    [matchId, number],
  )
  if (!result.rows[0]) throw new ApiError(409, 'Active innings does not exist')
  return result.rows[0]
}

async function currentState(client: PoolClient, match: LockedMatch, status = match.status, result: string | null = null): Promise<IngestDeliveryResult['currentMatchState']> {
  let activeInnings: (InningsScoreState & { number: number }) | null = null
  if (match.active_innings_number !== null) {
    const result = await client.query<LockedInnings>(
      `SELECT i.id, i.innings_number, i.batting_team_id, batting.code AS batting_team_code,
              batting.name AS batting_team_name, i.bowling_team_id, bowling.name AS bowling_team_name,
              i.runs, i.wickets, i.legal_balls_bowled, i.target_runs, i.overs_limit,
              i.extras_wides, i.extras_no_balls, i.extras_byes, i.extras_leg_byes, i.is_complete
         FROM innings i JOIN teams batting ON batting.id = i.batting_team_id
         JOIN teams bowling ON bowling.id = i.bowling_team_id
        WHERE i.match_id = $1 AND i.innings_number = $2`,
      [match.id, match.active_innings_number],
    )
    const row = result.rows[0]
    if (!row) throw new Error('Active innings reference is missing')
    activeInnings = { number: row.innings_number, ...stateFromInnings(row) }
  }
  return {
    status,
    activeInningsNumber: match.active_innings_number,
    winnerTeamCode: null,
    result,
    activeInnings,
  }
}

async function ensurePlayersExist(client: PoolClient, input: DeliveryInput): Promise<void> {
  const ids = [input.batterId, input.bowlerId, input.dismissedPlayerId].filter((id): id is string => id !== null)
  if (!ids.length) return
  const result = await client.query<{ id: string }>('SELECT id FROM players WHERE id = ANY($1::uuid[])', [ids])
  if (new Set(result.rows.map((row) => row.id.toLowerCase())).size !== new Set(ids).size) {
    throw new ApiError(422, 'One or more player references do not exist')
  }
}

async function resultAfterCommit(client: PoolClient, match: LockedMatch, event: PersistedDelivery, duplicate: boolean): Promise<IngestDeliveryResult> {
  const currentMatch = await client.query<{
    status: string
    active_innings_number: number | null
    winner_team_code: string | null
    result_text: string | null
  }>(
    `SELECT m.status, m.active_innings_number, winner.code AS winner_team_code, m.result_text
       FROM matches m LEFT JOIN teams winner ON winner.id = m.winner_team_id
      WHERE m.id = $1`,
    [match.id],
  )
  const latest = currentMatch.rows[0]
  const stateMatch = { ...match, status: latest.status, active_innings_number: latest.active_innings_number }
  const state = await currentState(client, stateMatch, latest.status, latest.result_text)
  state.winnerTeamCode = latest.winner_team_code
  return { duplicate, matchId: match.external_key, delivery: mapDelivery(event), currentMatchState: state }
}

async function duplicateResult(client: PoolClient, match: LockedMatch, row: PersistedDelivery, input: DeliveryInput): Promise<IngestDeliveryResult> {
  if (!deliveryPayloadMatches({
    inningsNumber: Number(row.innings_number),
    idempotencyKey: row.idempotency_key,
    batterRuns: Number(row.batter_runs),
    extraRuns: Number(row.extra_runs),
    extraType: row.extra_type,
    isLegalDelivery: row.is_legal_delivery,
    batterId: row.batter_id,
    bowlerId: row.bowler_id,
    wicketType: row.wicket_type,
    dismissedPlayerId: row.dismissed_player_id,
    occurredAt: row.occurred_at,
  }, input)) throw new DeliveryConflictError()
  const result = await resultAfterCommit(client, match, row, true)
  await client.query('COMMIT')
  return result
}

function isIdempotencyUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const pgError = error as { code?: string; constraint?: string }
  return pgError.code === '23505' && pgError.constraint === 'deliveries_match_idempotency_uq'
}

async function readDuplicateAfterUniqueConflict(input: DeliveryInput): Promise<IngestDeliveryResult> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const match = await lockMatchForRead(client, input.matchKey)
    const row = await findDuplicate(client, match.id, input.idempotencyKey)
    if (!row) throw new DeliveryConflictError('Delivery idempotency conflict could not be resolved')
    const result = await duplicateResult(client, match, row, input)
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

async function lockMatchForRead(client: PoolClient, key: string): Promise<LockedMatch> {
  const result = await client.query<LockedMatch>(
    `SELECT m.id, m.external_key, m.status, m.format, m.total_overs,
            m.active_innings_number, m.last_delivery_sequence::text,
            m.team_a_id, ta.name AS team_a_name, m.team_b_id, tb.name AS team_b_name
       FROM matches m
       JOIN teams ta ON ta.id = m.team_a_id JOIN teams tb ON tb.id = m.team_b_id
      WHERE m.external_key = $1`,
    [key],
  )
  if (!result.rows[0]) throw new ApiError(404, 'Match not found')
  return result.rows[0]
}

export async function ingestDelivery(rawInput: unknown): Promise<IngestDeliveryResult> {
  let input: DeliveryInput
  try {
    input = normalizeDeliveryInput(rawInput)
  } catch (error) {
    if (error instanceof DeliveryInputError) throw new ApiError(400, error.message)
    throw error
  }

  let client: PoolClient | null = await pool.connect()
  let uniqueConflict = false
  try {
    await client.query('BEGIN')
    const match = await lockMatch(client, input.matchKey)
    const duplicate = await findDuplicate(client, match.id, input.idempotencyKey)
    if (duplicate) return await duplicateResult(client, match, duplicate, input)

    if (match.status !== 'live') throw new ApiError(409, 'Match is not live')
    if (!['T20', 'ODI'].includes(match.format)) throw new ApiError(409, 'Delivery scoring supports limited-overs matches only')
    if (match.active_innings_number === null || match.active_innings_number !== input.inningsNumber) {
      throw new ApiError(409, 'Delivery does not target the active innings')
    }
    const innings = await lockInnings(client, match.id, input.inningsNumber)
    if (innings.is_complete) throw new ApiError(409, 'Innings is complete')
    await ensurePlayersExist(client, input)

    const limitOvers = innings.overs_limit ?? match.total_overs
    if (limitOvers === null) throw new ApiError(409, 'Innings has no legal-ball limit')
    const legalBallLimit = Number(limitOvers) * 6
    const before = stateFromInnings(innings)
    let scoring: ReturnType<typeof scoreDelivery>
    try {
      scoring = scoreDelivery(before, input, legalBallLimit, innings.target_runs)
    } catch (error) {
      if (error instanceof DeliveryInputError) throw new ApiError(400, error.message)
      throw error
    }

    const latestResult = await client.query<{ over_number: number; delivery_in_over: number; is_legal_delivery: boolean }>(
      `SELECT over_number, delivery_in_over, is_legal_delivery
         FROM deliveries WHERE innings_id = $1 ORDER BY sequence_no DESC LIMIT 1`,
      [innings.id],
    )
    const position = nextEventPosition(before.legalBalls, latestResult.rows[0] ? {
      overNumber: latestResult.rows[0].over_number,
      deliveryInOver: latestResult.rows[0].delivery_in_over,
      isLegalDelivery: latestResult.rows[0].is_legal_delivery,
    } : undefined)
    const { overNumber, deliveryInOver } = position
    if (overNumber > 32767 || deliveryInOver > 32767) throw new ApiError(409, 'Delivery event position exceeds supported bounds')

    const nextSequenceBigInt = BigInt(match.last_delivery_sequence) + 1n
    if (nextSequenceBigInt > MAX_INT8) throw new ApiError(409, 'Match delivery sequence is exhausted')
    const nextSequence = nextSequenceBigInt.toString()
    const allocated = await client.query<{ last_delivery_sequence: string }>(
      `UPDATE matches
          SET last_delivery_sequence = $2::bigint, updated_at = now()
        WHERE id = $1
        RETURNING last_delivery_sequence::text`,
      [match.id, nextSequence],
    )
    if (allocated.rows[0].last_delivery_sequence !== nextSequence) throw new Error('Delivery sequence allocation mismatch')

    const inserted = await client.query<PersistedDelivery>(
      `INSERT INTO deliveries (
         match_id, innings_id, sequence_no, idempotency_key, over_number, delivery_in_over,
         batter_id, bowler_id, batter_runs, extra_runs, extra_type, is_legal_delivery,
         wicket_type, dismissed_player_id, occurred_at,
         innings_runs_after, innings_wickets_after, legal_balls_after,
         extras_wides_after, extras_no_balls_after, extras_byes_after, extras_leg_byes_after
       ) VALUES (
         $1,$2,$3::bigint,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
         $16,$17,$18,$19,$20,$21,$22
       ) RETURNING *, $23::smallint AS innings_number`,
      [
        match.id, innings.id, nextSequence, input.idempotencyKey, overNumber, deliveryInOver,
        input.batterId, input.bowlerId, input.batterRuns, input.extraRuns, input.extraType,
        input.isLegalDelivery, input.wicketType, input.dismissedPlayerId, input.occurredAt,
        scoring.innings.runs, scoring.innings.wickets, scoring.innings.legalBalls,
        scoring.innings.extras.wides, scoring.innings.extras.noBalls,
        scoring.innings.extras.byes, scoring.innings.extras.legByes, input.inningsNumber,
      ],
    )
    const event = inserted.rows[0]
    await client.query(
      `INSERT INTO commentary_jobs (delivery_id, match_id) VALUES ($1, $2) ON CONFLICT (delivery_id) DO NOTHING`,
      [event.id, match.id],
    )

    const inningComplete = scoring.inningsComplete || scoring.matchComplete
    await client.query(
      `UPDATE innings
          SET runs = $2, wickets = $3, legal_balls_bowled = $4,
              extras_wides = $5, extras_no_balls = $6, extras_byes = $7, extras_leg_byes = $8,
              is_complete = $9
        WHERE id = $1`,
      [
        innings.id, scoring.innings.runs, scoring.innings.wickets, scoring.innings.legalBalls,
        scoring.innings.extras.wides, scoring.innings.extras.noBalls, scoring.innings.extras.byes,
        scoring.innings.extras.legByes, inningComplete,
      ],
    )

    if (inningComplete && innings.target_runs !== null) {
      const outcome = limitedOversResult({
        battingTeamName: innings.batting_team_name,
        bowlingTeamName: innings.bowling_team_name,
        runs: scoring.innings.runs,
        wickets: scoring.innings.wickets,
        targetRuns: innings.target_runs,
      })
      const winnerId = outcome.winner === 'batting' ? innings.batting_team_id : outcome.winner === 'bowling' ? innings.bowling_team_id : null
      await client.query(
        `UPDATE matches
            SET status = 'completed', active_innings_number = NULL,
                winner_team_id = $2, result_text = $3, updated_at = now()
          WHERE id = $1`,
        [match.id, winnerId, outcome.resultText],
      )
    } else if (inningComplete) {
      await client.query('UPDATE matches SET active_innings_number = NULL, updated_at = now() WHERE id = $1', [match.id])
    }

    await applyCommittedDeliveryToPredictions(client, {
      matchId: match.id,
      inningsId: innings.id,
      over: overNumber,
      deliveryId: event.id,
      inningsComplete: inningComplete,
    })

    const result = await resultAfterCommit(client, match, event, false)
    await commitThenNotify(
      () => client!.query('COMMIT'),
      { matchId: match.external_key, sequence: result.delivery.sequence },
    )
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    uniqueConflict = isIdempotencyUniqueViolation(error)
    client.release()
    client = null
    if (uniqueConflict) return readDuplicateAfterUniqueConflict(input)
    throw error
  } finally {
    client?.release()
  }
}

/**
 * Begins the second limited-overs innings after an explicitly completed first innings.
 * No later/Test innings or tournament-specific transitions are inferred here.
 */
export async function activateChaseInnings(matchKey: string): Promise<{ inningsNumber: 2; targetRuns: number }> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const match = await lockMatch(client, matchKey)
    if (match.status !== 'live' || match.active_innings_number !== null || !['T20', 'ODI'].includes(match.format)) {
      throw new ApiError(409, 'Match is not at a supported innings break')
    }
    const previousResult = await client.query<LockedInnings>(
      `SELECT i.id, i.innings_number, i.batting_team_id, batting.code AS batting_team_code,
              batting.name AS batting_team_name, i.bowling_team_id, bowling.name AS bowling_team_name,
              i.runs, i.wickets, i.legal_balls_bowled, i.target_runs, i.overs_limit,
              i.extras_wides, i.extras_no_balls, i.extras_byes, i.extras_leg_byes, i.is_complete
         FROM innings i JOIN teams batting ON batting.id = i.batting_team_id
         JOIN teams bowling ON bowling.id = i.bowling_team_id
        WHERE i.match_id = $1 AND i.innings_number = 1 FOR UPDATE OF i`,
      [match.id],
    )
    const first = previousResult.rows[0]
    if (!first?.is_complete || first.target_runs !== null) throw new ApiError(409, 'First innings is not complete')
    if (first.runs >= 2_147_483_647) throw new ApiError(409, 'Target exceeds supported range')
    const targetRuns = first.runs + 1
    const oversLimit = first.overs_limit ?? match.total_overs
    if (oversLimit === null) throw new ApiError(409, 'Match has no limited-overs innings limit')
    const existing = await client.query<{ innings_number: number; batting_team_id: string; bowling_team_id: string; target_runs: number | null; is_complete: boolean }>(
      `SELECT innings_number, batting_team_id, bowling_team_id, target_runs, is_complete
         FROM innings WHERE match_id = $1 AND innings_number = 2 FOR UPDATE`,
      [match.id],
    )
    if (existing.rows[0]) {
      const next = existing.rows[0]
      if (next.batting_team_id !== first.bowling_team_id || next.bowling_team_id !== first.batting_team_id || next.target_runs !== targetRuns || next.is_complete) {
        throw new ApiError(409, 'Existing chase innings does not match the completed first innings')
      }
    } else {
      await client.query(
        `INSERT INTO innings (
           match_id, innings_number, batting_team_id, bowling_team_id,
           runs, wickets, legal_balls_bowled, target_runs, overs_limit,
           extras_wides, extras_no_balls, extras_byes, extras_leg_byes, is_complete
         ) VALUES ($1,2,$2,$3,0,0,0,$4,$5,0,0,0,0,false)`,
        [match.id, first.bowling_team_id, first.batting_team_id, targetRuns, oversLimit],
      )
    }
    await client.query('UPDATE matches SET active_innings_number = 2, updated_at = now() WHERE id = $1', [match.id])
    await client.query('COMMIT')
    return { inningsNumber: 2, targetRuns }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
