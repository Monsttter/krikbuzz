import type { PoolClient, QueryResultRow } from 'pg'
import { pool } from '../config/database'
import { ApiError } from '../errors/api-error'
import { makeBallPage, makeCommentaryCursor, mapCommentaryDeliveryPosition, mapInnings } from '../utils/match-mapping'
import type { MatchBallDto, MatchDto } from '../types/match-api'
import type { AskMatchContextDto } from '../types/ask'

type DbMatch = QueryResultRow & {
  id: string
  external_key: string
  data_kind: 'genuine' | 'simulated'
  status: MatchDto['status']
  competition: string
  match_label: string | null
  format: MatchDto['format']
  venue: string | null
  city: string | null
  starts_at: Date | null
  toss_summary: string | null
  total_overs: number | null
  result_text: string | null
  winner_team_code: string | null
  simulator_match_number: number | null
  last_delivery_sequence: string | number
  active_innings_number: number | null
  team_a_code: string
  team_a_name: string
  team_a_short_name: string
  team_b_code: string
  team_b_name: string
  team_b_short_name: string
}

type DbInnings = QueryResultRow & Record<string, unknown>

function safeSequence(value: string | number): number {
  const sequence = Number(value)
  if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error('Database sequence is outside the supported API range')
  return sequence
}

function mapMatch(row: DbMatch, innings: MatchDto['innings']): MatchDto {
  return {
    id: row.external_key,
    dataKind: row.data_kind,
    status: row.status,
    competition: row.competition,
    matchLabel: row.match_label,
    format: row.format,
    venue: row.venue,
    city: row.city,
    startsAt: row.starts_at?.toISOString() ?? null,
    tossSummary: row.toss_summary,
    totalOvers: row.total_overs,
    result: row.result_text,
    winnerTeamCode: row.winner_team_code,
    simulatorMatchNumber: row.simulator_match_number === null ? null : Number(row.simulator_match_number),
    lastSequence: safeSequence(row.last_delivery_sequence),
    activeInningsNumber: row.active_innings_number === null ? null : Number(row.active_innings_number),
    teams: [
      { code: row.team_a_code, name: row.team_a_name, shortName: row.team_a_short_name },
      { code: row.team_b_code, name: row.team_b_name, shortName: row.team_b_short_name },
    ],
    innings,
  }
}

const MATCH_SELECT = `
  SELECT m.id, m.external_key, m.data_kind, m.status, c.name AS competition,
         m.match_label, m.format, m.venue, m.city, m.starts_at, m.toss_summary,
         m.total_overs, m.result_text, m.last_delivery_sequence, m.active_innings_number,
         m.simulator_match_number,
         winner.code AS winner_team_code,
         ta.code AS team_a_code, ta.name AS team_a_name, ta.short_name AS team_a_short_name,
         tb.code AS team_b_code, tb.name AS team_b_name, tb.short_name AS team_b_short_name
    FROM matches m
    JOIN competitions c ON c.id = m.competition_id
    JOIN teams ta ON ta.id = m.team_a_id
    JOIN teams tb ON tb.id = m.team_b_id
    LEFT JOIN teams winner ON winner.id = m.winner_team_id
`

const INNINGS_SELECT = `
  SELECT i.innings_number, batting.code AS batting_team_code, bowling.code AS bowling_team_code,
         i.runs, i.wickets, i.legal_balls_bowled, i.target_runs, i.overs_limit,
         i.is_complete,
         i.extras_wides, i.extras_no_balls, i.extras_byes, i.extras_leg_byes
    FROM innings i
    JOIN teams batting ON batting.id = i.batting_team_id
    JOIN teams bowling ON bowling.id = i.bowling_team_id
   WHERE i.match_id = $1
   ORDER BY i.innings_number ASC
`

export interface MatchFilters {
  statuses?: string[]
  dataKind?: string
  competition?: string
  team?: string
  format?: string
  q?: string
  limit: number
}

export async function listMatches(filters: MatchFilters): Promise<MatchDto[]> {
  const values: unknown[] = []
  const conditions: string[] = []
  const bind = (value: unknown): string => {
    values.push(value)
    return `$${values.length}`
  }
  if (filters.statuses) conditions.push(`m.status = ANY(${bind(filters.statuses)}::text[])`)
  if (filters.dataKind) conditions.push(`m.data_kind = ${bind(filters.dataKind)}`)
  if (filters.competition) conditions.push(`c.name ILIKE ${bind(`%${filters.competition}%`)}`)
  if (filters.team) conditions.push(`(ta.code = ${bind(filters.team)} OR tb.code = $${values.length})`)
  if (filters.format) conditions.push(`m.format = ${bind(filters.format)}`)
  if (filters.q) {
    const search = bind(`%${filters.q}%`)
    conditions.push(`(m.external_key ILIKE ${search} OR coalesce(m.match_label, '') ILIKE ${search} OR coalesce(m.venue, '') ILIKE ${search} OR coalesce(m.city, '') ILIKE ${search} OR c.name ILIKE ${search} OR ta.name ILIKE ${search} OR tb.name ILIKE ${search})`)
  }
  const limit = bind(filters.limit)
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''

  const result = await pool.query<DbMatch & { innings_json: unknown }>(
    `WITH selected_matches AS (
       ${MATCH_SELECT}
       ${where}
       ORDER BY CASE
                  WHEN m.id = (SELECT current_match_id FROM simulator_control WHERE singleton = true) THEN 0
                  WHEN m.status = 'live' THEN 1
                  WHEN m.status = 'completed' THEN 2
                  WHEN m.status = 'scheduled' THEN 3
                  ELSE 4
                END ASC,
                CASE WHEN m.status = 'completed' THEN m.simulator_match_number END DESC NULLS LAST,
                CASE WHEN m.status = 'completed' THEN m.starts_at END DESC NULLS LAST,
                CASE WHEN m.status = 'scheduled' THEN m.starts_at END ASC NULLS LAST,
                m.external_key ASC
       LIMIT ${limit}
     )
     SELECT sm.*, coalesce(inn.innings_json, '[]'::json) AS innings_json
       FROM selected_matches sm
       LEFT JOIN LATERAL (
         SELECT json_agg(json_build_object(
           'innings_number', i.innings_number,
           'batting_team_code', batting.code,
           'bowling_team_code', bowling.code,
           'runs', i.runs, 'wickets', i.wickets,
           'legal_balls_bowled', i.legal_balls_bowled,
           'target_runs', i.target_runs, 'overs_limit', i.overs_limit, 'is_complete', i.is_complete,
           'extras_wides', i.extras_wides, 'extras_no_balls', i.extras_no_balls,
           'extras_byes', i.extras_byes, 'extras_leg_byes', i.extras_leg_byes
         ) ORDER BY i.innings_number) AS innings_json
           FROM innings i
           JOIN teams batting ON batting.id = i.batting_team_id
           JOIN teams bowling ON bowling.id = i.bowling_team_id
          WHERE i.match_id = sm.id
       ) inn ON true
      ORDER BY CASE
                 WHEN sm.id = (SELECT current_match_id FROM simulator_control WHERE singleton = true) THEN 0
                 WHEN sm.status = 'live' THEN 1
                 WHEN sm.status = 'completed' THEN 2
                 WHEN sm.status = 'scheduled' THEN 3
                 ELSE 4
               END ASC,
               CASE WHEN sm.status = 'completed' THEN sm.simulator_match_number END DESC NULLS LAST,
               CASE WHEN sm.status = 'completed' THEN sm.starts_at END DESC NULLS LAST,
               CASE WHEN sm.status = 'scheduled' THEN sm.starts_at END ASC NULLS LAST,
               sm.external_key ASC`,
    values,
  )

  return result.rows.map((row) => {
    const rawInnings = typeof row.innings_json === 'string' ? JSON.parse(row.innings_json) as DbInnings[] : row.innings_json as DbInnings[]
    return mapMatch(row, rawInnings.map(mapInnings))
  })
}

async function findMatch(client: PoolClient, key: string): Promise<DbMatch | null> {
  const result = await client.query<DbMatch>(`${MATCH_SELECT} WHERE m.external_key = $1`, [key])
  return result.rows[0] ?? null
}

async function withSnapshot<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

export async function getMatch(key: string): Promise<MatchDto> {
  return withSnapshot(async (client) => {
    const row = await findMatch(client, key)
    if (!row) throw new ApiError(404, 'Match not found')
    const innings = await client.query<DbInnings>(INNINGS_SELECT, [row.id])
    return mapMatch(row, innings.rows.map(mapInnings))
  })
}

export async function getScorecard(key: string, inningsNumber?: number) {
  return withSnapshot(async (client) => {
    const match = await findMatch(client, key)
    if (!match) throw new ApiError(404, 'Match not found')
    const values: unknown[] = [match.id]
    const selector = inningsNumber === undefined ? '' : ` AND i.innings_number = $${values.push(inningsNumber)}`
    const rows = await client.query<DbInnings>(
      `${INNINGS_SELECT.replace('ORDER BY i.innings_number ASC', `${selector} ORDER BY i.innings_number ASC`)}`,
      values,
    )
    return {
      matchId: match.external_key,
      innings: rows.rows.map((row) => ({ ...mapInnings(row), detailAvailable: false })),
    }
  })
}

export async function getBalls(key: string, since: number, limit: number) {
  return withSnapshot(async (client) => {
    const match = await findMatch(client, key)
    if (!match) throw new ApiError(404, 'Match not found')
    const lastSequence = safeSequence(match.last_delivery_sequence)
    const mapped = await selectBallRows(client, match.id, since, limit)
    const page = makeBallPage(mapped, since, limit, lastSequence)
    return {
      matchId: match.external_key,
      since,
      ...page,
    }
  })
}

export async function getReplayBoundary(key: string): Promise<{ matchId: string; lastSequence: number }> {
  const result = await pool.query<{ external_key: string; last_delivery_sequence: string }>(
    'SELECT external_key, last_delivery_sequence::text FROM matches WHERE external_key = $1',
    [key],
  )
  const row = result.rows[0]
  if (!row) throw new ApiError(404, 'Match not found')
  return { matchId: row.external_key, lastSequence: safeSequence(row.last_delivery_sequence) }
}

export async function getBallsThrough(key: string, since: number, limit: number, throughSequence: number): Promise<{ balls: MatchBallDto[]; hasMore: boolean }> {
  return withSnapshot(async (client) => {
    const match = await findMatch(client, key)
    if (!match) throw new ApiError(404, 'Match not found')
    const rows = await selectBallRows(client, match.id, since, limit, throughSequence)
    const page = makeBallPage(rows, since, limit, throughSequence)
    return { balls: page.balls, hasMore: page.hasMore }
  })
}

async function selectBallRows(client: PoolClient, matchId: string, since: number, limit: number, throughSequence?: number): Promise<MatchBallDto[]> {
  const throughClause = throughSequence === undefined ? '' : ' AND d.sequence_no <= $3::bigint'
  const limitParam = throughSequence === undefined ? '$3' : '$4'
  const values = throughSequence === undefined
    ? [matchId, since, limit + 1]
    : [matchId, since, throughSequence, limit + 1]
  const result = await client.query(
    `SELECT d.sequence_no, i.innings_number, d.over_number, d.delivery_in_over,
            d.batter_runs, d.extra_runs, d.extra_type, d.is_legal_delivery,
            batter.name AS batter_name, bowler.name AS bowler_name,
            d.wicket_type, dismissed.name AS dismissed_player_name, d.occurred_at,
            d.innings_runs_after, d.innings_wickets_after, d.legal_balls_after,
            d.extras_wides_after, d.extras_no_balls_after, d.extras_byes_after, d.extras_leg_byes_after
       FROM deliveries d
       JOIN innings i ON i.id = d.innings_id AND i.match_id = d.match_id
       LEFT JOIN players batter ON batter.id = d.batter_id
       LEFT JOIN players bowler ON bowler.id = d.bowler_id
       LEFT JOIN players dismissed ON dismissed.id = d.dismissed_player_id
      WHERE d.match_id = $1 AND d.sequence_no > $2${throughClause}
      ORDER BY d.sequence_no ASC
      LIMIT ${limitParam}`,
    values,
  )
  return result.rows.map((row): MatchBallDto => {
    const hasSnapshot = row.innings_runs_after !== null && row.innings_wickets_after !== null && row.legal_balls_after !== null
    return {
      sequence: safeSequence(row.sequence_no),
      inningsNumber: Number(row.innings_number),
      overNumber: Number(row.over_number),
      deliveryInOver: Number(row.delivery_in_over),
      batterRuns: Number(row.batter_runs),
      extraRuns: Number(row.extra_runs),
      extraType: row.extra_type,
      isLegalDelivery: row.is_legal_delivery,
      batter: row.batter_name ? { name: row.batter_name } : null,
      bowler: row.bowler_name ? { name: row.bowler_name } : null,
      wicketType: row.wicket_type,
      dismissedPlayer: row.dismissed_player_name ? { name: row.dismissed_player_name } : null,
      occurredAt: new Date(row.occurred_at).toISOString(),
      scoreAfterDelivery: hasSnapshot ? {
        runs: Number(row.innings_runs_after),
        wickets: Number(row.innings_wickets_after),
        legalBalls: Number(row.legal_balls_after),
        extras: {
          wides: row.extras_wides_after === null ? null : Number(row.extras_wides_after),
          noBalls: row.extras_no_balls_after === null ? null : Number(row.extras_no_balls_after),
          byes: row.extras_byes_after === null ? null : Number(row.extras_byes_after),
          legByes: row.extras_leg_byes_after === null ? null : Number(row.extras_leg_byes_after),
        },
      } : null,
    }
  })
}

export async function getCommentary(key: string, cursor: { occurredAt: string; id: string } | null, limit: number) {
  const result = await pool.query(
    `SELECT m.external_key AS match_id, ce.id, ce.entry_type, ce.text,
            ce.ai_generated, ce.source, ce.occurred_at, d.sequence_no AS delivery_sequence,
            i.innings_number, d.over_number, d.legal_balls_after, d.is_legal_delivery, d.delivery_in_over,
            batter.name AS batter_name, bowler.name AS bowler_name
       FROM matches m
       LEFT JOIN commentary_entries ce ON ce.match_id = m.id
       LEFT JOIN deliveries d ON d.id = ce.delivery_id AND d.match_id = ce.match_id
       LEFT JOIN innings i ON i.id = d.innings_id AND i.match_id = d.match_id
       LEFT JOIN players batter ON batter.id = d.batter_id
       LEFT JOIN players bowler ON bowler.id = d.bowler_id
       LEFT JOIN commentary_entries cursor_entry ON cursor_entry.id = $3::uuid AND cursor_entry.match_id = m.id
       LEFT JOIN deliveries cursor_delivery ON cursor_delivery.id = cursor_entry.delivery_id AND cursor_delivery.match_id = m.id
      WHERE m.external_key = $1
        AND ce.id IS NOT NULL
        AND ($3::uuid IS NULL OR (cursor_entry.id IS NOT NULL AND CASE
          WHEN cursor_delivery.sequence_no IS NOT NULL
            THEN d.sequence_no IS NULL OR d.sequence_no < cursor_delivery.sequence_no OR
              (d.sequence_no = cursor_delivery.sequence_no AND (ce.occurred_at, ce.id) < ($2::timestamptz, $3::uuid))
          ELSE d.sequence_no IS NULL AND (ce.occurred_at, ce.id) < ($2::timestamptz, $3::uuid)
        END))
      ORDER BY (d.sequence_no IS NULL) ASC, d.sequence_no DESC NULLS LAST, ce.occurred_at DESC, ce.id DESC
      LIMIT $4`,
    [key, cursor?.occurredAt ?? null, cursor?.id ?? null, limit + 1],
  )
  if (!result.rows.length) {
    const exists = await pool.query('SELECT 1 FROM matches WHERE external_key = $1', [key])
    if (!exists.rowCount) throw new ApiError(404, 'Match not found')
    return { matchId: key, items: [], nextCursor: null as string | null, hasMore: false }
  }
  const hasMore = result.rows.length > limit
  const selected = result.rows.slice(0, limit)
  const last = selected.at(-1)
  return {
    matchId: key,
    items: selected.map((row) => ({
      id: row.id,
      entryType: row.entry_type,
      text: row.text,
      aiGenerated: row.ai_generated,
      source: row.source,
      occurredAt: new Date(row.occurred_at).toISOString(),
      deliverySequence: row.delivery_sequence === null ? null : safeSequence(row.delivery_sequence),
      delivery: mapCommentaryDeliveryPosition(row),
    })),
    nextCursor: hasMore && last ? makeCommentaryCursor(new Date(last.occurred_at).toISOString(), last.id) : null,
    hasMore,
  }
}

export interface CommentaryDeliveryFacts {
  matchKey: string; sequence: number; inningsNumber: number; overNumber: number; deliveryInOver: number;
  batter: string | null; bowler: string | null; batterRuns: number; extraRuns: number; extraType: string | null;
  wicketType: string | null; dismissedPlayer: string | null; isLegalDelivery: boolean;
  runsAfter: number; wicketsAfter: number; legalBallsAfter: number; targetRuns: number | null; oversLimit: number | null; inningsComplete: boolean; matchComplete: boolean; occurredAt: string;
}

export async function getCommentaryDeliveryFacts(matchKey: string, sequence: number): Promise<CommentaryDeliveryFacts | null> {
  const result = await pool.query(
    `SELECT m.external_key, d.sequence_no, i.innings_number, d.over_number, d.delivery_in_over,
            batter.name AS batter_name, bowler.name AS bowler_name, dismissed.name AS dismissed_name,
            d.batter_runs, d.extra_runs, d.extra_type, d.wicket_type, d.is_legal_delivery,
            d.innings_runs_after, d.innings_wickets_after, d.legal_balls_after, i.target_runs, i.overs_limit,
            i.is_complete AS innings_complete, (m.status = 'completed') AS match_complete, d.occurred_at
       FROM matches m JOIN deliveries d ON d.match_id=m.id
       JOIN innings i ON i.id=d.innings_id AND i.match_id=d.match_id
       LEFT JOIN players batter ON batter.id=d.batter_id LEFT JOIN players bowler ON bowler.id=d.bowler_id
       LEFT JOIN players dismissed ON dismissed.id=d.dismissed_player_id
      WHERE m.external_key=$1 AND d.sequence_no=$2`, [matchKey, sequence],
  )
  const row = result.rows[0]
  if (!row || row.innings_runs_after === null || row.innings_wickets_after === null || row.legal_balls_after === null) return null
  return { matchKey, sequence: safeSequence(row.sequence_no), inningsNumber: Number(row.innings_number), overNumber: Number(row.over_number),
    deliveryInOver: Number(row.delivery_in_over), batter: row.batter_name ?? null, bowler: row.bowler_name ?? null,
    batterRuns: Number(row.batter_runs), extraRuns: Number(row.extra_runs), extraType: row.extra_type ?? null,
    wicketType: row.wicket_type ?? null, dismissedPlayer: row.dismissed_name ?? null, isLegalDelivery: Boolean(row.is_legal_delivery),
    runsAfter: Number(row.innings_runs_after), wicketsAfter: Number(row.innings_wickets_after), legalBallsAfter: Number(row.legal_balls_after),
    targetRuns: row.target_runs === null ? null : Number(row.target_runs), oversLimit: row.overs_limit === null ? null : Number(row.overs_limit), inningsComplete: Boolean(row.innings_complete),
    matchComplete: Boolean(row.match_complete), occurredAt: new Date(row.occurred_at).toISOString() }
}

export async function findPendingCommentaryJobs(limit = 20): Promise<Array<{ matchKey: string; sequence: number }>> {
  await pool.query(`DELETE FROM commentary_jobs WHERE created_at < now() - interval '15 minutes'`)
  const result = await pool.query(
    `SELECT m.external_key, d.sequence_no
       FROM commentary_jobs j JOIN deliveries d ON d.id=j.delivery_id AND d.match_id=j.match_id
       JOIN matches m ON m.id=j.match_id
      WHERE j.created_at >= now() - interval '15 minutes' AND j.failed_at IS NULL
      ORDER BY j.created_at ASC LIMIT $1`, [Math.max(1, Math.min(limit, 20))],
  )
  return result.rows.map((row) => ({ matchKey: row.external_key, sequence: safeSequence(row.sequence_no) }))
}

export async function markCommentaryJobFailed(matchKey: string, sequence: number): Promise<void> {
  await pool.query(
    `UPDATE commentary_jobs j SET failed_at=clock_timestamp()
      FROM deliveries d JOIN matches m ON m.id=d.match_id
     WHERE j.delivery_id=d.id AND j.match_id=d.match_id AND m.external_key=$1 AND d.sequence_no=$2 AND j.failed_at IS NULL`,
    [matchKey, sequence],
  )
}

export async function persistDeliveryCommentary(facts: CommentaryDeliveryFacts, text: string, source: 'ai_assisted_template' | 'deterministic') {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const inserted = await client.query(
      `INSERT INTO commentary_entries (match_id, delivery_id, entry_type, text, ai_generated, source, occurred_at)
       SELECT m.id, d.id, 'delivery', $3, $4, $5, d.occurred_at
         FROM matches m JOIN deliveries d ON d.match_id=m.id AND d.sequence_no=$2
        WHERE m.external_key=$1
       ON CONFLICT (delivery_id) WHERE entry_type='delivery' AND delivery_id IS NOT NULL DO NOTHING
       RETURNING id, entry_type, text, ai_generated, source, occurred_at`,
      [facts.matchKey, facts.sequence, text, source === 'ai_assisted_template', source],
    )
    const created = inserted.rows.length > 0
    const selected = created ? inserted.rows[0] : (await client.query(
      `SELECT id, entry_type, text, ai_generated, source, occurred_at FROM commentary_entries
        WHERE delivery_id=(SELECT d.id FROM deliveries d JOIN matches m ON m.id=d.match_id WHERE m.external_key=$1 AND d.sequence_no=$2)
          AND entry_type='delivery'`, [facts.matchKey, facts.sequence],
    )).rows[0]
    await client.query(
      `DELETE FROM commentary_jobs WHERE delivery_id=(SELECT d.id FROM deliveries d JOIN matches m ON m.id=d.match_id WHERE m.external_key=$1 AND d.sequence_no=$2)`,
      [facts.matchKey, facts.sequence],
    )
    await client.query('COMMIT')
    return selected ? { created, item: { id: selected.id, entryType: selected.entry_type, text: selected.text, aiGenerated: selected.ai_generated, source: selected.source,
      occurredAt: new Date(selected.occurred_at).toISOString(), deliverySequence: facts.sequence,
      delivery: { inningsNumber: facts.inningsNumber, notation: `${facts.overNumber}.${facts.deliveryInOver}`, attempt: facts.deliveryInOver, batter: facts.batter, bowler: facts.bowler } } } : null
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally { client.release() }
}

export async function getStats(key: string) {
  return withSnapshot(async (client) => {
    const match = await findMatch(client, key)
    if (!match) throw new ApiError(404, 'Match not found')
    const innings = await client.query<DbInnings>(INNINGS_SELECT, [match.id])
    const count = await client.query<{ count: string }>('SELECT count(*)::text AS count FROM deliveries WHERE match_id = $1', [match.id])
    const deliveryCount = Number(count.rows[0].count)
    return {
      matchId: match.external_key,
      innings: innings.rows.map(mapInnings),
      deliveryHistory: { deliveryCount, completeness: deliveryCount === 0 ? 'none' : 'unknown' },
      analyticsAvailable: false,
      runBreakdown: null,
      runsPerOver: null,
      partnerships: null,
      winProbability: null,
    }
  })
}

export async function getAskMatchContext(key: string): Promise<AskMatchContextDto> {
  return withSnapshot(async (client) => {
    const match = await findMatch(client, key)
    if (!match) throw new ApiError(404, 'Match not found')
    const snapshot = await client.query<{ snapshot_at: Date }>('SELECT transaction_timestamp() AS snapshot_at')
    const inningsResult = await client.query<DbInnings & { batting_team_name: string }>(
        `SELECT i.innings_number, batting.code AS batting_team_code, batting.name AS batting_team_name,
                bowling.code AS bowling_team_code, i.runs, i.wickets, i.legal_balls_bowled,
                i.target_runs, i.overs_limit, i.is_complete
           FROM innings i JOIN teams batting ON batting.id=i.batting_team_id
           JOIN teams bowling ON bowling.id=i.bowling_team_id
          WHERE i.match_id=$1 ORDER BY i.innings_number`, [match.id],
      )
    const deliveriesResult = await client.query(
        `SELECT d.sequence_no, i.innings_number, d.over_number, d.delivery_in_over,
                batter.name AS batter_name, bowler.name AS bowler_name, d.batter_runs, d.extra_runs,
                d.extra_type, d.wicket_type, d.is_legal_delivery, d.occurred_at,
                d.innings_runs_after, d.innings_wickets_after, d.legal_balls_after
           FROM deliveries d JOIN innings i ON i.id=d.innings_id AND i.match_id=d.match_id
           LEFT JOIN players batter ON batter.id=d.batter_id
           LEFT JOIN players bowler ON bowler.id=d.bowler_id
          WHERE d.match_id=$1 ORDER BY d.sequence_no DESC LIMIT 8`, [match.id],
      )
    const countResult = await client.query<{ count: string }>('SELECT count(*)::text AS count FROM deliveries WHERE match_id=$1', [match.id])
    const innings = inningsResult.rows.map((row) => {
      const runs = Number(row.runs)
      const wickets = Number(row.wickets)
      const legalBalls = Number(row.legal_balls_bowled)
      const targetRuns = row.target_runs === null ? null : Number(row.target_runs)
      const oversLimit = row.overs_limit === null ? null : Number(row.overs_limit)
      const legalBallsRemaining = oversLimit === null ? null : Math.max(0, oversLimit * 6 - legalBalls)
      const runsRequired = targetRuns === null ? null : Math.max(0, targetRuns - runs)
      return {
        number: Number(row.innings_number), battingTeamCode: String(row.batting_team_code), battingTeamName: String(row.batting_team_name),
        bowlingTeamCode: String(row.bowling_team_code), runs, wickets, legalBalls,
        overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`, targetRuns, oversLimit, isComplete: Boolean(row.is_complete),
        runsRequired, legalBallsRemaining,
        currentRunRate: legalBalls > 0 ? Number((runs * 6 / legalBalls).toFixed(2)) : null,
        requiredRunRate: runsRequired !== null && legalBallsRemaining !== null && legalBallsRemaining > 0
          ? Number((runsRequired * 6 / legalBallsRemaining).toFixed(2)) : null,
      }
    })
    const count = Number(countResult.rows[0]?.count ?? 0)
    const lastSequence = safeSequence(match.last_delivery_sequence)
    const complete = count > 0 && count === lastSequence
    const recentDeliveries = deliveriesResult.rows.reverse().map((row) => ({
      sequence: safeSequence(row.sequence_no), inningsNumber: Number(row.innings_number), overNumber: Number(row.over_number),
      deliveryInOver: Number(row.delivery_in_over), batter: row.batter_name ?? null, bowler: row.bowler_name ?? null,
      batterRuns: Number(row.batter_runs), extraRuns: Number(row.extra_runs), extraType: row.extra_type,
      wicketType: row.wicket_type, isLegalDelivery: Boolean(row.is_legal_delivery), occurredAt: new Date(row.occurred_at).toISOString(),
      score: row.innings_runs_after === null || row.innings_wickets_after === null || row.legal_balls_after === null ? null : {
        runs: Number(row.innings_runs_after), wickets: Number(row.innings_wickets_after), legalBalls: Number(row.legal_balls_after),
      },
    }))
    return {
      matchKey: match.external_key, dataKind: match.data_kind, status: match.status, format: match.format,
      activeInningsNumber: match.active_innings_number === null ? null : Number(match.active_innings_number),
      matchLabel: match.match_label, teams: [
        { code: match.team_a_code, name: match.team_a_name }, { code: match.team_b_code, name: match.team_b_name },
      ], venue: [match.venue, match.city].filter(Boolean).join(', ') || null, result: match.result_text,
      innings, recentDeliveries,
      deliveryHistory: { count, completeness: lastSequence === 0 ? 'none' : complete ? 'complete' : 'partial' },
      playerStatisticsAvailable: false,
      asOf: { deliverySequence: lastSequence, snapshotAt: new Date(snapshot.rows[0].snapshot_at).toISOString() },
    }
  })
}

export async function getSimulatorMatchStatus() {
  const result = await pool.query<{
    external_key: string | null
    status: string | null
    simulator_match_number: number | null
  }>(
    `SELECT m.external_key,m.status,m.simulator_match_number
       FROM simulator_control c LEFT JOIN matches m ON m.id=c.current_match_id
      WHERE c.singleton=true`,
  )
  if (!result.rows[0]) throw new ApiError(503, 'Simulator state is unavailable')
  return {
    currentMatchId: result.rows[0].external_key,
    matchStatus: result.rows[0].status,
    simulatorMatchNumber: result.rows[0].simulator_match_number,
  }
}
