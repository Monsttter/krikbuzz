import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { assertDedicatedLocalTestUrl } from '../src/utils/test-database-safety'

const testDatabaseUrl = process.env.KRIKBUZZ_DELIVERY_TEST_DATABASE_URL

if (!testDatabaseUrl) {
  test('delivery integration tests require KRIKBUZZ_DELIVERY_TEST_DATABASE_URL', { skip: true }, () => undefined)
} else {
  test('transactional delivery integration suite (dedicated local database only)', async (suite) => {
    const parsed = assertDedicatedLocalTestUrl(testDatabaseUrl)
    assert.equal(parsed.port || '5432', '5433', 'integration database must use the dedicated local PostgreSQL port')
    const dotenvPath = process.env.DOTENV_CONFIG_PATH
    assert.ok(dotenvPath, 'DOTENV_CONFIG_PATH must point to an empty temporary dotenv file')
    assert.notEqual(resolve(dotenvPath), resolve(__dirname, '..', '.env'), 'backend/.env is forbidden')
    assert.equal(statSync(dotenvPath).size, 0, 'temporary dotenv file must be empty')

    process.env.DATABASE_URL = testDatabaseUrl
    const [{ pool }, engine, repository] = await Promise.all([
      import('../src/config/database'),
      import('../src/services/delivery-ingestion.service'),
      import('../src/repositories/match.repository'),
    ])
    suite.after(async () => pool.end())

    interface Fixture {
      matchId: string
      matchKey: string
      competitionId: string
      teamAId: string
      teamBId: string
      battingTeamId: string
      bowlingTeamId: string
    }

    async function createFixture(options: { runs?: number; wickets?: number; legalBalls?: number; target?: number | null; oversLimit?: number; completed?: boolean } = {}): Promise<Fixture> {
      const suffix = randomUUID().replaceAll('-', '').slice(0, 7).toUpperCase()
      const matchKey = `delivery-test-${suffix.toLowerCase()}`
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const competition = await client.query<{ id: string }>(
          'INSERT INTO competitions (name, season) VALUES ($1, NULL) RETURNING id',
          [`Delivery Test ${suffix}`],
        )
        const teams = await Promise.all([
          client.query<{ id: string }>('INSERT INTO teams (code,name,short_name) VALUES ($1,$2,$3) RETURNING id', [`X${suffix}`, `Test Batting ${suffix}`, 'Batting']),
          client.query<{ id: string }>('INSERT INTO teams (code,name,short_name) VALUES ($1,$2,$3) RETURNING id', [`Y${suffix}`, `Test Bowling ${suffix}`, 'Bowling']),
        ])
        const teamAId = teams[0].rows[0].id
        const teamBId = teams[1].rows[0].id
        const match = await client.query<{ id: string }>(
          `INSERT INTO matches (external_key,competition_id,team_a_id,team_b_id,format,status,data_kind,total_overs)
           VALUES ($1,$2,$3,$4,'T20','live','simulated',$5) RETURNING id`,
          [matchKey, competition.rows[0].id, teamAId, teamBId, options.oversLimit ?? 2],
        )
        await client.query(
          `INSERT INTO innings (
             match_id,innings_number,batting_team_id,bowling_team_id,runs,wickets,
             legal_balls_bowled,target_runs,overs_limit,extras_wides,extras_no_balls,extras_byes,extras_leg_byes,is_complete
          ) VALUES ($1,1,$2,$3,$4,$5,$6,$7,$8,0,0,0,0,$9)`,
          [match.rows[0].id, teamAId, teamBId, options.runs ?? 0, options.wickets ?? 0, options.legalBalls ?? 0, options.target ?? null, options.oversLimit ?? 2, options.completed ?? false],
        )
        await client.query('UPDATE matches SET active_innings_number = $2 WHERE id = $1', [match.rows[0].id, options.completed ? null : 1])
        await client.query('COMMIT')
        return {
          matchId: match.rows[0].id,
          matchKey,
          competitionId: competition.rows[0].id,
          teamAId,
          teamBId,
          battingTeamId: teamAId,
          bowlingTeamId: teamBId,
        }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      } finally {
        client.release()
      }
    }

    async function disposeFixture(fixture: Fixture): Promise<void> {
      await pool.query('DELETE FROM matches WHERE id = $1', [fixture.matchId])
      await pool.query('DELETE FROM teams WHERE id = ANY($1::uuid[])', [[fixture.teamAId, fixture.teamBId]])
      await pool.query('DELETE FROM competitions WHERE id = $1', [fixture.competitionId])
    }

    async function withFixture(
      options: Parameters<typeof createFixture>[0],
      work: (fixture: Fixture) => Promise<void>,
    ): Promise<void> {
      const fixture = await createFixture(options)
      try { await work(fixture) } finally { await disposeFixture(fixture) }
    }

    function event(matchKey: string, overrides: Record<string, unknown> = {}) {
      return {
        matchKey,
        inningsNumber: 1,
        idempotencyKey: randomUUID(),
        batterRuns: 1,
        extraRuns: 0,
        extraType: null,
        isLegalDelivery: true,
        occurredAt: '2026-12-27T12:00:00.000Z',
        ...overrides,
      }
    }

    await suite.test('inserts atomically, returns a score snapshot, and replays through read API', async () => {
      await withFixture({}, async (fixture) => {
        const delivery = event(fixture.matchKey)
        const first = await engine.ingestDelivery(delivery)
        assert.equal(first.duplicate, false)
        assert.equal(first.delivery.sequence, 1)
        assert.equal(first.delivery.scoreAfterDelivery?.runs, 1)
        const later = await engine.ingestDelivery(event(fixture.matchKey, { batterRuns: 2 }))
        assert.equal(later.delivery.sequence, 2)
        const retry = await engine.ingestDelivery(delivery)
        assert.equal(retry.duplicate, true)
        assert.equal(retry.delivery.sequence, 1)
        assert.equal(retry.delivery.scoreAfterDelivery?.runs, 1)
        assert.equal(retry.currentMatchState.activeInnings?.runs, 3)
        await assert.rejects(engine.ingestDelivery({ ...delivery, batterRuns: 2 }), engine.DeliveryConflictError)
        const replay = await repository.getBalls(fixture.matchKey, 0, 100)
        assert.equal(replay.lastSequence, 2)
        assert.deepEqual(replay.balls.map((ball) => ball.sequence), [1, 2])
        assert.equal(replay.hasMore, false)
        const deliveryCount = await pool.query('SELECT count(*)::int AS count FROM deliveries WHERE match_id = $1', [fixture.matchId])
        assert.equal(deliveryCount.rows[0].count, 2)
        const rows = await pool.query('SELECT runs, legal_balls_bowled FROM innings WHERE match_id = $1', [fixture.matchId])
        assert.deepEqual([rows.rows[0].runs, rows.rows[0].legal_balls_bowled], [3, 2])
      })
    })

    await suite.test('serializes concurrent deliveries into increasing committed sequences', async () => {
      await withFixture({}, async (fixture) => {
        const results = await Promise.all([
          engine.ingestDelivery(event(fixture.matchKey)),
          engine.ingestDelivery(event(fixture.matchKey)),
        ])
        assert.deepEqual(results.map((row) => row.delivery.sequence).sort((a, b) => a - b), [1, 2])
        const row = await pool.query('SELECT last_delivery_sequence FROM matches WHERE id = $1', [fixture.matchId])
        assert.equal(Number(row.rows[0].last_delivery_sequence), 2)
      })
    })

    await suite.test('rolls sequence allocation back on a unique sequence failure', async () => {
      await withFixture({}, async (fixture) => {
        const blockerKey = randomUUID()
        await pool.query(
          `INSERT INTO deliveries (match_id,innings_id,sequence_no,idempotency_key,over_number,delivery_in_over,
             batter_runs,extra_runs,is_legal_delivery,occurred_at)
           SELECT m.id,i.id,1,$2,1,1,0,0,true,'2026-12-27T12:00:00Z'
             FROM matches m JOIN innings i ON i.match_id = m.id
            WHERE m.id = $1 AND i.innings_number = 1`,
          [fixture.matchId, blockerKey],
        )
        await assert.rejects(engine.ingestDelivery(event(fixture.matchKey)))
        let state = await pool.query('SELECT last_delivery_sequence FROM matches WHERE id = $1', [fixture.matchId])
        assert.equal(Number(state.rows[0].last_delivery_sequence), 0)
        await pool.query('DELETE FROM deliveries WHERE match_id = $1', [fixture.matchId])
        const accepted = await engine.ingestDelivery(event(fixture.matchKey))
        assert.equal(accepted.delivery.sequence, 1)
      })
    })

    await suite.test('assigns illegal delivery attempts distinct event positions from legal-ball notation', async () => {
      await withFixture({ legalBalls: 5 }, async (fixture) => {
        const wide = () => event(fixture.matchKey, { batterRuns: 0, extraRuns: 1, extraType: 'wide', isLegalDelivery: false })
        const first = await engine.ingestDelivery(wide())
        const second = await engine.ingestDelivery(wide())
        const legal = await engine.ingestDelivery(event(fixture.matchKey))
        const nextOver = await engine.ingestDelivery(event(fixture.matchKey))
        assert.deepEqual(
          [first, second, legal, nextOver].map((row) => [row.delivery.overNumber, row.delivery.deliveryInOver]),
          [[1, 6], [1, 7], [1, 8], [2, 1]],
        )
        assert.equal(nextOver.delivery.scoreAfterDelivery?.legalBalls, 7)
      })
    })

    await suite.test('completes a chase, permits its final idempotent retry, then rejects new events', async () => {
      await withFixture({ target: 1 }, async (fixture) => {
        const finalEvent = event(fixture.matchKey)
        const completed = await engine.ingestDelivery(finalEvent)
        assert.equal(completed.currentMatchState.status, 'completed')
        assert.equal(completed.currentMatchState.winnerTeamCode, (await pool.query('SELECT code FROM teams WHERE id = $1', [fixture.battingTeamId])).rows[0].code)
        assert.equal((await engine.ingestDelivery(finalEvent)).duplicate, true)
        const persisted = await pool.query(
          `SELECT m.last_delivery_sequence, i.runs, i.wickets, count(d.id)::int AS deliveries
             FROM matches m JOIN innings i ON i.match_id = m.id AND i.innings_number = 1
             LEFT JOIN deliveries d ON d.match_id = m.id
            WHERE m.id = $1
            GROUP BY m.last_delivery_sequence, i.runs, i.wickets`,
          [fixture.matchId],
        )
        assert.deepEqual(
          [Number(persisted.rows[0].last_delivery_sequence), persisted.rows[0].runs, persisted.rows[0].wickets, persisted.rows[0].deliveries],
          [1, 1, 0, 1],
        )
        await assert.rejects(engine.ingestDelivery(event(fixture.matchKey)), /Match is not live/)
      })
    })

    await suite.test('activates a fresh chase after a completed first innings without resetting state', async () => {
      await withFixture({ runs: 42, legalBalls: 12, completed: true }, async (fixture) => {
        const started = await engine.activateChaseInnings(fixture.matchKey)
        assert.deepEqual(started, { inningsNumber: 2, targetRuns: 43 })
        const result = await pool.query(
          `SELECT m.active_innings_number, i.target_runs, i.runs, i.legal_balls_bowled,
                  i.batting_team_id, i.bowling_team_id
             FROM matches m JOIN innings i ON i.match_id = m.id AND i.innings_number = 2
            WHERE m.id = $1`,
          [fixture.matchId],
        )
        assert.deepEqual(
          [result.rows[0].active_innings_number, result.rows[0].target_runs, result.rows[0].runs, result.rows[0].legal_balls_bowled],
          [2, 43, 0, 0],
        )
        assert.equal(result.rows[0].batting_team_id, fixture.bowlingTeamId)
        assert.equal(result.rows[0].bowling_team_id, fixture.battingTeamId)
      })
    })
  })
}
