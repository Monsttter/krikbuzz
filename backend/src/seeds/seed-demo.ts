import type { PoolClient } from 'pg'
import { pool } from '../config/database'

interface TeamSeed {
  code: string
  name: string
  shortName: string
}

async function ensureTeam(client: PoolClient, team: TeamSeed): Promise<string> {
  const inserted = await client.query<{ id: string; name: string; short_name: string }>(
    `INSERT INTO teams (code, name, short_name)
     VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING
     RETURNING id, name, short_name`,
    [team.code, team.name, team.shortName],
  )

  const existing = inserted.rows[0] ?? (await client.query<{ id: string; name: string; short_name: string }>(
    `SELECT id, name, short_name
       FROM teams
      WHERE lower(code) = lower($1)`,
    [team.code],
  )).rows[0]

  if (!existing) {
    throw new Error(`Could not resolve the seeded team ${team.code}`)
  }
  if (existing.name !== team.name || existing.short_name !== team.shortName) {
    throw new Error(`Existing team ${team.code} has different reference data; refusing to overwrite it`)
  }

  return existing.id
}

async function ensureCompetition(client: PoolClient, name: string): Promise<string> {
  const inserted = await client.query<{ id: string; name: string; season: string | null }>(
    `INSERT INTO competitions (name, season)
     VALUES ($1, NULL)
     ON CONFLICT DO NOTHING
     RETURNING id, name, season`,
    [name],
  )

  const existing = inserted.rows[0] ?? (await client.query<{ id: string; name: string; season: string | null }>(
    `SELECT id, name, season
       FROM competitions
      WHERE lower(name) = lower($1) AND coalesce(season, '') = ''`,
    [name],
  )).rows[0]

  if (!existing) {
    throw new Error('Could not resolve the seeded competition')
  }
  if (existing.name !== name || existing.season !== null) {
    throw new Error('Existing competition has different reference data; refusing to overwrite it')
  }

  return existing.id
}

async function ensureDemoMatch(
  client: PoolClient,
  input: { competitionId: string; australiaId: string; indiaId: string },
): Promise<{ id: string; created: boolean }> {
  const inserted = await client.query<{
    id: string
    data_kind: string
    competition_id: string
    team_a_id: string
    team_b_id: string
    format: string
  }>(
    `INSERT INTO matches (
       external_key, competition_id, team_a_id, team_b_id, format, status,
       data_kind, match_label, venue, city, toss_summary, starts_at, total_overs
     ) VALUES ('demo', $1, $2, $3, 'T20', 'live', 'simulated', '3rd T20I',
               'Narendra Modi Stadium', 'Ahmedabad',
               'India won the toss and chose to bowl', NULL, 20)
     ON CONFLICT (external_key) DO NOTHING
     RETURNING id, data_kind, competition_id, team_a_id, team_b_id, format`,
    [input.competitionId, input.australiaId, input.indiaId],
  )

  const existing = inserted.rows[0] ?? (await client.query<{
    id: string
    data_kind: string
    competition_id: string
    team_a_id: string
    team_b_id: string
    format: string
  }>(
    `SELECT id, data_kind, competition_id, team_a_id, team_b_id, format
       FROM matches
      WHERE external_key = 'demo'
      FOR UPDATE`,
  )).rows[0]

  if (!existing) {
    throw new Error('Could not resolve the demo match')
  }
  if (existing.data_kind !== 'simulated') {
    throw new Error('The existing demo match is not simulated; refusing to modify it')
  }
  if (
    existing.competition_id !== input.competitionId ||
    existing.team_a_id !== input.australiaId ||
    existing.team_b_id !== input.indiaId ||
    existing.format !== 'T20'
  ) {
    throw new Error('The existing demo match has different identity data; refusing to overwrite it')
  }

  return { id: existing.id, created: inserted.rows.length > 0 }
}

async function ensureInnings(
  client: PoolClient,
  input: {
    matchId: string
    inningsNumber: number
    battingTeamId: string
    bowlingTeamId: string
    runs: number
    wickets: number
    legalBalls: number
    targetRuns: number | null
    oversLimit: number
    extras: { wides: number | null; noBalls: number | null; byes: number | null; legByes: number | null }
  },
): Promise<void> {
  await client.query(
    `INSERT INTO innings (
       match_id, innings_number, batting_team_id, bowling_team_id, runs, wickets,
       legal_balls_bowled, target_runs, overs_limit,
       extras_wides, extras_no_balls, extras_byes, extras_leg_byes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (match_id, innings_number) DO NOTHING`,
    [
      input.matchId,
      input.inningsNumber,
      input.battingTeamId,
      input.bowlingTeamId,
      input.runs,
      input.wickets,
      input.legalBalls,
      input.targetRuns,
      input.oversLimit,
      input.extras.wides,
      input.extras.noBalls,
      input.extras.byes,
      input.extras.legByes,
    ],
  )
}

async function seedDemo(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not configured')
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    const australiaId = await ensureTeam(client, {
      code: 'AUS',
      name: 'Australia',
      shortName: 'Australia',
    })
    const indiaId = await ensureTeam(client, {
      code: 'IND',
      name: 'India',
      shortName: 'India',
    })
    const competitionId = await ensureCompetition(client, 'International T20 Series')
    const match = await ensureDemoMatch(client, { competitionId, australiaId, indiaId })

    await ensureInnings(client, {
      matchId: match.id,
      inningsNumber: 1,
      battingTeamId: australiaId,
      bowlingTeamId: indiaId,
      runs: 200,
      wickets: 6,
      legalBalls: 120,
      targetRuns: null,
      oversLimit: 20,
      extras: { wides: null, noBalls: null, byes: null, legByes: null },
    })
    await ensureInnings(client, {
      matchId: match.id,
      inningsNumber: 2,
      battingTeamId: indiaId,
      bowlingTeamId: australiaId,
      runs: 156,
      wickets: 4,
      legalBalls: 104,
      targetRuns: 201,
      oversLimit: 20,
      extras: { wides: 6, noBalls: 1, byes: 0, legByes: 3 },
    })

    // Only initialize state for the match created by this seed run. Existing
    // operational match/innings state is preserved on every rerun.
    if (match.created) {
      await client.query(
        `UPDATE innings SET is_complete = true
          WHERE match_id = $1 AND innings_number = 1`,
        [match.id],
      )
      const activated = await client.query(
        `UPDATE matches SET active_innings_number = 2
          WHERE id = $1 AND active_innings_number IS NULL
            AND status = 'live' AND data_kind = 'simulated'`,
        [match.id],
      )
      if (activated.rowCount !== 1) throw new Error('Could not initialize the new simulated demo match state')
    }

    await client.query('COMMIT')
    console.log('Demo match seed ensured; existing match and innings state preserved.')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
    await pool.end()
  }
}

seedDemo().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown seed error'
  console.error(`Demo match seed failed: ${message}`)
  process.exitCode = 1
})
