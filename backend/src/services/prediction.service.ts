import type { PoolClient, QueryResultRow } from 'pg'
import { pool } from '../config/database'
import { ApiError } from '../errors/api-error'
import { bucketForRuns, eligibleTargetOver, PREDICTION_BUCKETS, scorePrediction, type PredictionBucket } from './prediction-scoring'

interface MatchRow extends QueryResultRow {
  id: string
  external_key: string
  status: string
  format: string
  total_overs: number | null
  data_kind: 'genuine' | 'simulated'
  active_innings_number: number | null
}

interface InningsRow extends QueryResultRow {
  id: string
  innings_number: number
  legal_balls_bowled: number
  overs_limit: number | null
  is_complete: boolean
}

interface RoundRow extends QueryResultRow {
  id: string
  status: 'open' | 'locked' | 'settled' | 'voided'
  actual_runs: number | null
  actual_bucket: PredictionBucket | null
  locked_at: Date | null
  settled_at: Date | null
  voided_at: Date | null
}

async function findMatch(key: string): Promise<MatchRow> {
  const result = await pool.query<MatchRow>(
    `SELECT id, external_key, status, format, data_kind, total_overs, active_innings_number
       FROM matches WHERE external_key = $1`, [key],
  )
  if (!result.rows[0]) throw new ApiError(404, 'Match not found')
  return result.rows[0]
}

async function activeTarget(client: Pick<PoolClient, 'query'>, match: MatchRow): Promise<{
  innings: InningsRow
  over: number
  limit: number
} | null> {
  if (match.status !== 'live' || match.active_innings_number === null || !['T20', 'ODI'].includes(match.format)) return null
  const inningsResult = await client.query<InningsRow>(
    `SELECT id, innings_number, legal_balls_bowled, overs_limit, is_complete
       FROM innings WHERE match_id = $1 AND innings_number = $2`,
    [match.id, match.active_innings_number],
  )
  const innings = inningsResult.rows[0]
  if (!innings || innings.is_complete) return null
  const limit = innings.overs_limit ?? match.total_overs
  if (limit === null || limit < 1) return null
  const last = await client.query<{ over_number: number | null }>(
    'SELECT max(over_number)::int AS over_number FROM deliveries WHERE innings_id = $1', [innings.id],
  )
  const over = eligibleTargetOver(innings.legal_balls_bowled, last.rows[0]?.over_number ?? null)
  return over <= limit ? { innings, over, limit } : null
}

export async function getCurrentPrediction(matchKey: string, userId?: string) {
  const match = await findMatch(matchKey)
  const target = await activeTarget(pool, match)
  if (!target) return { matchKey, dataKind: match.data_kind, opportunity: null }

  const roundResult = await pool.query<RoundRow>(
    `SELECT id, status, actual_runs, actual_bucket, locked_at, settled_at, voided_at
       FROM prediction_rounds WHERE match_id = $1 AND innings_id = $2 AND target_over = $3`,
    [match.id, target.innings.id, target.over],
  )
  const round = roundResult.rows[0]
  let existingPrediction: Record<string, unknown> | null = null
  if (round && userId) {
    const prediction = await pool.query<{
      bucket: PredictionBucket
      status: 'pending' | 'settled' | 'voided'
      result: string | null
      awarded_points: number | null
      created_at: Date
      settled_at: Date | null
    }>(
      `SELECT bucket, status, result, awarded_points, created_at, settled_at
         FROM predictions WHERE round_id = $1 AND user_id = $2`, [round.id, userId],
    )
    const row = prediction.rows[0]
    if (row) {
      existingPrediction = {
        bucket: row.bucket,
        status: row.status,
        roundStatus: round.status,
        result: row.result,
        awardedPoints: row.awarded_points,
        createdAt: row.created_at.toISOString(),
        settledAt: row.settled_at?.toISOString() ?? null,
      }
    }
  }
  return {
    matchKey,
    dataKind: match.data_kind,
    opportunity: {
      innings: target.innings.innings_number,
      over: target.over,
      buckets: PREDICTION_BUCKETS,
      status: round?.status ?? 'open',
      existingPrediction,
      settlement: round?.status === 'settled'
        ? { actualRuns: round.actual_runs, actualBucket: round.actual_bucket, settledAt: round.settled_at?.toISOString() ?? null }
        : null,
    },
  }
}

export async function submitPrediction(input: {
  matchKey: string
  userId: string
  innings: number
  over: number
  bucket: PredictionBucket
}) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const matchResult = await client.query<MatchRow>(
      `SELECT id, external_key, status, format, data_kind, total_overs, active_innings_number
         FROM matches WHERE external_key = $1 FOR UPDATE`, [input.matchKey],
    )
    const match = matchResult.rows[0]
    if (!match) throw new ApiError(404, 'Match not found')
    if (match.status !== 'live' || match.active_innings_number === null || !['T20', 'ODI'].includes(match.format)) {
      throw new ApiError(409, 'No prediction opportunity is open for this match')
    }
    if (match.active_innings_number !== input.innings) throw new ApiError(409, 'Prediction target is stale or ineligible')
    const inningsResult = await client.query<InningsRow>(
      `SELECT id, innings_number, legal_balls_bowled, overs_limit, is_complete
         FROM innings WHERE match_id = $1 AND innings_number = $2 FOR UPDATE`,
      [match.id, input.innings],
    )
    const innings = inningsResult.rows[0]
    if (!innings || innings.is_complete) {
      throw new ApiError(409, 'Prediction target is stale or ineligible')
    }
    const overLimit = innings.overs_limit ?? match.total_overs
    if (overLimit === null || overLimit < 1) throw new ApiError(409, 'Prediction target is stale or ineligible')
    const last = await client.query<{ over_number: number | null }>(
      'SELECT max(over_number)::int AS over_number FROM deliveries WHERE innings_id = $1', [innings.id],
    )
    const currentTarget = eligibleTargetOver(innings.legal_balls_bowled, last.rows[0]?.over_number ?? null)
    if (input.over !== currentTarget || input.over > overLimit) {
      throw new ApiError(409, 'Prediction target is stale, locked or ineligible')
    }

    const insertedRound = await client.query<RoundRow>(
      `INSERT INTO prediction_rounds (match_id, innings_id, target_over)
       VALUES ($1, $2, $3)
       ON CONFLICT (match_id, innings_id, target_over) DO NOTHING
       RETURNING id, status, actual_runs, actual_bucket, locked_at, settled_at, voided_at`,
      [match.id, innings.id, input.over],
    )
    let round = insertedRound.rows[0]
    if (!round) {
      const existing = await client.query<RoundRow>(
        `SELECT id, status, actual_runs, actual_bucket, locked_at, settled_at, voided_at
           FROM prediction_rounds WHERE match_id=$1 AND innings_id=$2 AND target_over=$3 FOR UPDATE`,
        [match.id, innings.id, input.over],
      )
      round = existing.rows[0]
    }
    if (!round || round.status !== 'open') throw new ApiError(409, 'Prediction round is locked or closed')

    await client.query(
      `INSERT INTO predictions (round_id, user_id, bucket) VALUES ($1, $2, $3)`,
      [round.id, input.userId, input.bucket],
    )
    await client.query('COMMIT')
    return {
      matchKey: match.external_key,
      prediction: { innings: innings.innings_number, over: input.over, bucket: input.bucket, status: 'pending' as const },
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      throw new ApiError(409, 'A prediction already exists for this round')
    }
    throw error
  } finally {
    client.release()
  }
}

export async function applyCommittedDeliveryToPredictions(client: PoolClient, input: {
  matchId: string
  inningsId: string
  over: number
  deliveryId: string
  inningsComplete: boolean
}) {
  await client.query(
    `UPDATE prediction_rounds
        SET status='locked', first_delivery_id=$4, locked_at=now()
      WHERE match_id=$1 AND innings_id=$2 AND target_over=$3 AND status='open'`,
    [input.matchId, input.inningsId, input.over, input.deliveryId],
  )

  if (input.inningsComplete) {
    await settleOrVoidRoundsForInnings(client, input.matchId, input.inningsId, input.over, true)
  } else {
    const legal = await client.query<{ legal_count: number }>(
      `SELECT count(*) FILTER (WHERE is_legal_delivery)::int AS legal_count
         FROM deliveries WHERE match_id=$1 AND innings_id=$2 AND over_number=$3`,
      [input.matchId, input.inningsId, input.over],
    )
    if (legal.rows[0]?.legal_count >= 6) await settleRound(client, input.matchId, input.inningsId, input.over)
  }
}

async function settleOrVoidRoundsForInnings(
  client: PoolClient, matchId: string, inningsId: string, endingOver: number, inningsComplete: boolean,
): Promise<void> {
  const rounds = await client.query<RoundRow & { target_over: number }>(
    `SELECT id, status, target_over, actual_runs, actual_bucket, locked_at, settled_at, voided_at
       FROM prediction_rounds WHERE match_id=$1 AND innings_id=$2 AND status IN ('open','locked')
       ORDER BY target_over FOR UPDATE`, [matchId, inningsId],
  )
  for (const round of rounds.rows) {
    if (round.status === 'open') {
      await voidRound(client, round.id, inningsComplete ? 'innings_completed_before_target_over' : 'target_over_not_started')
    } else if (round.status === 'locked' && round.target_over <= endingOver) {
      await settleRound(client, matchId, inningsId, round.target_over, true)
    } else if (round.status === 'locked') {
      await voidRound(client, round.id, 'innings_completed_before_target_over')
    }
  }
}

async function settleRound(
  client: PoolClient, matchId: string, inningsId: string, over: number, inningsComplete = false,
): Promise<void> {
  const selected = await client.query<RoundRow & { id: string; first_delivery_id: string | null }>(
    `SELECT id, status, actual_runs, actual_bucket, locked_at, settled_at, voided_at, first_delivery_id
       FROM prediction_rounds
      WHERE match_id=$1 AND innings_id=$2 AND target_over=$3 FOR UPDATE`, [matchId, inningsId, over],
  )
  const round = selected.rows[0]
  if (!round || round.status !== 'locked') return
  const events = await client.query<{
    event_count: number
    first_position: number | null
    last_position: number | null
    legal_count: number
    runs: number
    first_delivery_id: string | null
  }>(
    `SELECT count(*)::int AS event_count, min(delivery_in_over)::int AS first_position,
            max(delivery_in_over)::int AS last_position,
            count(*) FILTER (WHERE is_legal_delivery)::int AS legal_count,
            coalesce(sum(batter_runs + extra_runs),0)::int AS runs,
            (array_agg(id ORDER BY delivery_in_over))[1] AS first_delivery_id
       FROM deliveries WHERE match_id=$1 AND innings_id=$2 AND over_number=$3`,
    [matchId, inningsId, over],
  )
  const event = events.rows[0]
  const completeHistory = event.event_count > 0 && event.first_position === 1 && event.last_position === event.event_count &&
    event.first_delivery_id === round.first_delivery_id && (event.legal_count >= 6 || inningsComplete)
  if (!completeHistory) {
    await voidRound(client, round.id, 'delivery_history_incomplete')
    return
  }
  const actualBucket = bucketForRuns(event.runs)
  await client.query(
    `UPDATE prediction_rounds SET status='settled', actual_runs=$2, actual_bucket=$3, settled_at=now()
      WHERE id=$1 AND status='locked'`, [round.id, event.runs, actualBucket],
  )
  const pending = await client.query<{ id: string; bucket: PredictionBucket }>(
    `SELECT id, bucket FROM predictions WHERE round_id=$1 AND status='pending' FOR UPDATE`, [round.id],
  )
  for (const prediction of pending.rows) {
    const score = scorePrediction(prediction.bucket, actualBucket)
    await client.query(
      `UPDATE predictions SET status='settled',result=$2,awarded_points=$3,settled_at=now()
        WHERE id=$1 AND status='pending'`, [prediction.id, score.result, score.points],
    )
  }
}

async function voidRound(client: PoolClient, roundId: string, reason: string): Promise<void> {
  await client.query(
    `UPDATE prediction_rounds SET status='voided', voided_at=now(), void_reason=$2
      WHERE id=$1 AND status IN ('open','locked')`, [roundId, reason],
  )
  await client.query(
    `UPDATE predictions SET status='voided', result=NULL, awarded_points=0, settled_at=now()
      WHERE round_id=$1 AND status='pending'`, [roundId],
  )
}

export async function recoverPredictionRounds(): Promise<void> {
  const work = await pool.query<{ match_id: string }>(
    `SELECT DISTINCT match_id FROM prediction_rounds WHERE status IN ('open','locked') ORDER BY match_id`,
  )
  for (const candidate of work.rows) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const match = await client.query<{ id: string; status: string }>(
        'SELECT id,status FROM matches WHERE id=$1 FOR UPDATE', [candidate.match_id],
      )
      if (!match.rows[0]) { await client.query('COMMIT'); continue }
      const rounds = await client.query<RoundRow & { id: string; innings_id: string; target_over: number }>(
        `SELECT id,status,actual_runs,actual_bucket,locked_at,settled_at,voided_at,innings_id,target_over
           FROM prediction_rounds WHERE match_id=$1 AND status IN ('open','locked') ORDER BY innings_id,target_over FOR UPDATE`,
        [candidate.match_id],
      )
      for (const round of rounds.rows) {
        const innings = await client.query<{ is_complete: boolean }>(
          'SELECT is_complete FROM innings WHERE id=$1 AND match_id=$2', [round.innings_id, candidate.match_id],
        )
        const abandoned = match.rows[0].status === 'abandoned'
        const done = match.rows[0].status === 'completed' || innings.rows[0]?.is_complete === true
        if ((round.status === 'open' && done) || abandoned) await voidRound(client, round.id, 'match_or_innings_ended_before_target_over')
        else if (round.status === 'locked') {
          const completion = await client.query<{ legal_count: number; later_over: boolean }>(
            `SELECT count(*) FILTER (WHERE is_legal_delivery)::int AS legal_count,
                    EXISTS(SELECT 1 FROM deliveries later WHERE later.match_id=$1 AND later.innings_id=$2 AND later.over_number>$3) AS later_over
               FROM deliveries WHERE match_id=$1 AND innings_id=$2 AND over_number=$3`,
            [candidate.match_id, round.innings_id, round.target_over],
          )
          if (done || completion.rows[0].legal_count >= 6 || completion.rows[0].later_over) {
            await settleRound(client, candidate.match_id, round.innings_id, round.target_over, done)
          }
        }
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally { client.release() }
  }
}

export async function getPredictionHistory(input: { userId: string; matchKey?: string; limit: number; offset: number }) {
  const result = await pool.query<{
    external_key: string
    innings_number: number
    target_over: number
    bucket: PredictionBucket
    status: string
      round_status: string
    result: string | null
    awarded_points: number | null
    actual_runs: number | null
    actual_bucket: PredictionBucket | null
    created_at: Date
    settled_at: Date | null
  }>(
    `SELECT m.external_key, i.innings_number, r.target_over, p.bucket, p.status, r.status AS round_status, p.result,
            p.awarded_points, r.actual_runs, r.actual_bucket, p.created_at, p.settled_at
       FROM predictions p JOIN prediction_rounds r ON r.id=p.round_id
       JOIN matches m ON m.id=r.match_id JOIN innings i ON i.id=r.innings_id
      WHERE p.user_id=$1 AND ($2::text IS NULL OR m.external_key=$2)
      ORDER BY p.created_at DESC, p.id DESC LIMIT $3 OFFSET $4`,
    [input.userId, input.matchKey ?? null, input.limit, input.offset],
  )
  return { predictions: result.rows.map((row) => ({
    matchKey: row.external_key, innings: row.innings_number, over: row.target_over, bucket: row.bucket,
    status: row.status, roundStatus: row.round_status, result: row.result, awardedPoints: row.awarded_points,
    actualRuns: row.status === 'settled' ? row.actual_runs : null,
    actualBucket: row.status === 'settled' ? row.actual_bucket : null,
    createdAt: row.created_at.toISOString(), settledAt: row.settled_at?.toISOString() ?? null,
  })), limit: input.limit, offset: input.offset }
}

export async function getLeaderboard(input: { matchKey?: string; limit: number; offset: number }) {
  if (input.matchKey) await findMatch(input.matchKey)
  const result = await pool.query<{
    user_id: string
    display_name: string
    points: number
    settled_count: number
    exact_count: number
    adjacent_count: number
    rank: number
  }>(
    `WITH totals AS (
       SELECT u.id AS user_id, u.display_name,
              sum(p.awarded_points)::int AS points,
              count(*)::int AS settled_count,
              count(*) FILTER (WHERE p.result='exact')::int AS exact_count,
              count(*) FILTER (WHERE p.result='adjacent')::int AS adjacent_count
         FROM predictions p JOIN prediction_rounds r ON r.id=p.round_id
         JOIN users u ON u.id=p.user_id AND u.is_active=true
        WHERE p.status='settled' AND ($1::text IS NULL OR EXISTS (
          SELECT 1 FROM matches m WHERE m.id=r.match_id AND m.external_key=$1
        ))
        GROUP BY u.id,u.display_name
     ), ranked AS (
       SELECT *, rank() OVER (ORDER BY points DESC)::int AS rank FROM totals
     )
     SELECT user_id,display_name,points,settled_count,exact_count,adjacent_count,rank
       FROM ranked ORDER BY rank, lower(display_name), user_id
      LIMIT $2 OFFSET $3`,
    [input.matchKey ?? null, input.limit, input.offset],
  )
  return {
    scope: input.matchKey ? { type: 'match', matchKey: input.matchKey } : { type: 'global' },
    entries: result.rows.map((row) => ({
      rank: row.rank, displayName: row.display_name, points: row.points,
      settledPredictions: row.settled_count, exactPredictions: row.exact_count,
      adjacentPredictions: row.adjacent_count,
    })),
    limit: input.limit, offset: input.offset,
  }
}

export function isPredictionBucket(value: unknown): value is PredictionBucket {
  return typeof value === 'string' && (PREDICTION_BUCKETS as readonly string[]).includes(value)
}
