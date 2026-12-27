import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { assertDedicatedLocalTestUrl } from '../src/utils/test-database-safety'

const testDatabaseUrl = process.env.KRIKBUZZ_DELIVERY_TEST_DATABASE_URL

if (!testDatabaseUrl) {
  test('prediction integration tests require KRIKBUZZ_DELIVERY_TEST_DATABASE_URL', { skip: true }, () => undefined)
} else {
  test('prediction persistence integration suite (dedicated local database only)', async (suite) => {
    const parsed = assertDedicatedLocalTestUrl(testDatabaseUrl)
    assert.equal(parsed.port || '5432', '5433', 'integration database must use local PostgreSQL port 5433')
    const dotenvPath = process.env.DOTENV_CONFIG_PATH
    assert.ok(dotenvPath, 'DOTENV_CONFIG_PATH must point to an empty temporary dotenv file')
    assert.notEqual(resolve(dotenvPath), resolve(__dirname, '..', '.env'), 'backend/.env is forbidden')
    assert.equal(statSync(dotenvPath).size, 0, 'temporary dotenv file must be empty')
    process.env.DATABASE_URL = testDatabaseUrl
    const jwtEnvKeys = ['JWT_SECRET', 'JWT_ISSUER', 'JWT_AUDIENCE', 'JWT_ACCESS_TOKEN_TTL_SECONDS'] as const
    const previousJwtEnv = Object.fromEntries(jwtEnvKeys.map((key) => [key, process.env[key]]))
    process.env.JWT_SECRET = randomBytes(48).toString('base64url')
    process.env.JWT_ISSUER = 'krikbuzz-prediction-test'
    process.env.JWT_AUDIENCE = 'krikbuzz-prediction-client-test'
    process.env.JWT_ACCESS_TOKEN_TTL_SECONDS = '900'

    const [{ pool }, engine, predictions, jwtTools, { default: app }] = await Promise.all([
      import('../src/config/database'),
      import('../src/services/delivery-ingestion.service'),
      import('../src/services/prediction.service'),
      import('../src/auth/jwt'),
      import('../src/app'),
    ])
    const server = createServer(app)
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const baseUrl = `http://127.0.0.1:${address.port}`
    interface Fixture { matchId: string; matchKey: string; teamIds: string[]; competitionId: string; userIds: string[] }
    const fixtures: Fixture[] = []
    suite.after(async () => {
      for (const fixture of fixtures) {
        await pool.query('DELETE FROM predictions WHERE round_id IN (SELECT id FROM prediction_rounds WHERE match_id=$1)', [fixture.matchId])
        await pool.query('DELETE FROM prediction_rounds WHERE match_id=$1', [fixture.matchId])
        await pool.query('DELETE FROM matches WHERE id=$1', [fixture.matchId])
        await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [fixture.userIds])
        await pool.query('DELETE FROM teams WHERE id=ANY($1::uuid[])', [fixture.teamIds])
        await pool.query('DELETE FROM competitions WHERE id=$1', [fixture.competitionId])
      }
      if (server.listening) await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
      await pool.end()
      for (const key of jwtEnvKeys) {
        const oldValue = previousJwtEnv[key]
        if (oldValue === undefined) delete process.env[key]
        else process.env[key] = oldValue
      }
    })

    async function historyRequest(query: string, token?: string): Promise<Response> {
      return fetch(`${baseUrl}/api/predictions/me${query}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
    }

    async function createFixture(options: { legalBalls?: number; oversLimit?: number; target?: number | null; wickets?: number } = {}): Promise<Fixture> {
      const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toLowerCase()
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const competition = await client.query<{ id: string }>('INSERT INTO competitions(name) VALUES($1) RETURNING id', [`Prediction test ${suffix}`])
        const teams = await Promise.all([
          client.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`P${suffix.slice(0, 7)}`, `Predicting ${suffix}`, 'Predicting']),
          client.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`Q${suffix.slice(0, 7)}`, `Bowling ${suffix}`, 'Bowling']),
        ])
        const teamIds = teams.map((row) => row.rows[0].id)
        const matchKey = `prediction-test-${suffix}`
        const match = await client.query<{ id: string }>(
          `INSERT INTO matches(external_key,competition_id,team_a_id,team_b_id,format,status,data_kind,total_overs,active_innings_number)
           VALUES($1,$2,$3,$4,'T20','live','simulated',$5,1) RETURNING id`,
          [matchKey, competition.rows[0].id, teamIds[0], teamIds[1], options.oversLimit ?? 2],
        )
        await client.query(
          `INSERT INTO innings(match_id,innings_number,batting_team_id,bowling_team_id,runs,wickets,legal_balls_bowled,target_runs,overs_limit,
             extras_wides,extras_no_balls,extras_byes,extras_leg_byes,is_complete)
           VALUES($1,1,$2,$3,0,$4,$5,$6,$7,0,0,0,0,false)`,
          [match.rows[0].id, teamIds[0], teamIds[1], options.wickets ?? 0, options.legalBalls ?? 0, options.target ?? null, options.oversLimit ?? 2],
        )
        const users: string[] = []
        for (let i = 0; i < 4; i += 1) {
          const user = await client.query<{ id: string }>(
            `INSERT INTO users(email,display_name,password_hash) VALUES($1,$2,'test-only-hash') RETURNING id`,
            [`${suffix}-${i}@prediction.test`, `Prediction Fan ${i}`],
          )
          users.push(user.rows[0].id)
        }
        await client.query('COMMIT')
        const fixture = { matchId: match.rows[0].id, matchKey, teamIds, competitionId: competition.rows[0].id, userIds: users }
        fixtures.push(fixture)
        return fixture
      } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error }
      finally { client.release() }
    }

    function event(matchKey: string, overrides: Record<string, unknown> = {}) {
      return {
        matchKey, inningsNumber: 1, idempotencyKey: randomUUID(), batterRuns: 1, extraRuns: 0,
        extraType: null, isLegalDelivery: true, occurredAt: '2026-12-27T12:00:00.000Z', ...overrides,
      }
    }

    await suite.test('prediction history HTTP route authenticates, returns empty history, paginates and maps settlement fields', async () => {
      const fixture = await createFixture()
      const token = jwtTools.issueAccessToken(fixture.userIds[0], jwtTools.loadJwtConfig())
      const guest = await historyRequest('?limit=20&offset=0')
      assert.equal(guest.status, 401)
      assert.equal((await historyRequest('?limit=20&offset=0', 'not.a.valid.token')).status, 401)

      const emptyUserToken = jwtTools.issueAccessToken(fixture.userIds[1], jwtTools.loadJwtConfig())
      const emptyResponse = await historyRequest('?limit=20&offset=0', emptyUserToken)
      assert.equal(emptyResponse.status, 200)
      assert.deepEqual(await emptyResponse.json(), { predictions: [], limit: 20, offset: 0 })

      await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: fixture.userIds[0], innings: 1, over: 1, bucket: '6-10' })
      for (let index = 0; index < 6; index += 1) await engine.ingestDelivery(event(fixture.matchKey))
      await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: fixture.userIds[0], innings: 1, over: 2, bucket: '0-5' })

      const firstPageResponse = await historyRequest('?limit=1&offset=0', token)
      assert.equal(firstPageResponse.status, 200)
      const firstPage = await firstPageResponse.json() as { predictions: Array<{ over: number }>; limit: number; offset: number }
      assert.deepEqual([firstPage.limit, firstPage.offset, firstPage.predictions.length, firstPage.predictions[0].over], [1, 0, 1, 2])

      const secondPageResponse = await historyRequest('?limit=1&offset=1', token)
      assert.equal(secondPageResponse.status, 200)
      const secondPage = await secondPageResponse.json() as { predictions: Array<Record<string, unknown>>; limit: number; offset: number }
      assert.deepEqual([secondPage.limit, secondPage.offset, secondPage.predictions.length], [1, 1, 1])
      assert.deepEqual(secondPage.predictions[0], {
        matchKey: fixture.matchKey, innings: 1, over: 1, bucket: '6-10', status: 'settled', roundStatus: 'settled',
        result: 'exact', awardedPoints: 10, actualRuns: 6, actualBucket: '6-10',
        createdAt: secondPage.predictions[0].createdAt, settledAt: secondPage.predictions[0].settledAt,
      })
      assert.equal('email' in secondPage.predictions[0], false)
      assert.equal('userId' in secondPage.predictions[0], false)
    })

    await suite.test('submits once, serializes concurrent retries, settles all scoring classes and keeps tied leaderboard ranks', async () => {
      const fixture = await createFixture()
      const userIds = fixture.userIds
      await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: userIds[0], innings: 1, over: 1, bucket: '6-10' })
      await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: userIds[1], innings: 1, over: 1, bucket: '0-5' })
      await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: userIds[2], innings: 1, over: 1, bucket: '11+' })
      const concurrent = await Promise.allSettled([
        predictions.submitPrediction({ matchKey: fixture.matchKey, userId: userIds[3], innings: 1, over: 1, bucket: '6-10' }),
        predictions.submitPrediction({ matchKey: fixture.matchKey, userId: userIds[3], innings: 1, over: 1, bucket: '6-10' }),
      ])
      assert.equal(concurrent.filter((item) => item.status === 'fulfilled').length, 1)
      assert.equal(concurrent.filter((item) => item.status === 'rejected').length, 1)
      for (let index = 0; index < 6; index += 1) await engine.ingestDelivery(event(fixture.matchKey))
      const settled = await pool.query<{ bucket: string; awarded_points: number; result: string }>(
        `SELECT p.bucket,p.awarded_points,p.result FROM predictions p JOIN prediction_rounds r ON r.id=p.round_id
          WHERE r.match_id=$1 ORDER BY p.bucket`, [fixture.matchId],
      )
      assert.deepEqual(settled.rows.map((row) => [row.bucket, row.awarded_points, row.result]), [
        ['0-5', 3, 'adjacent'], ['11+', 3, 'adjacent'], ['6-10', 10, 'exact'], ['6-10', 10, 'exact'],
      ])
      await predictions.recoverPredictionRounds()
      await predictions.recoverPredictionRounds()
      const repeated = await pool.query<{ sum: number; count: number }>(
        `SELECT sum(p.awarded_points)::int AS sum,count(*)::int AS count FROM predictions p
          JOIN prediction_rounds r ON r.id=p.round_id WHERE r.match_id=$1`, [fixture.matchId],
      )
      assert.deepEqual([repeated.rows[0].sum, repeated.rows[0].count], [26, 4])
      const leaderboard = await predictions.getLeaderboard({ matchKey: fixture.matchKey, limit: 20, offset: 0 })
      assert.equal(leaderboard.entries[0].rank, 1)
      assert.equal(leaderboard.entries[1].rank, 1)
      assert.equal(leaderboard.entries[2].rank, 3)
    })

    await suite.test('wide and no-ball first attempts lock their targets while the following over remains available', async () => {
      for (const extraType of ['wide', 'no_ball'] as const) {
        const fixture = await createFixture()
        await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: fixture.userIds[0], innings: 1, over: 1, bucket: '0-5' })
        await engine.ingestDelivery(event(fixture.matchKey, {
          batterRuns: extraType === 'wide' ? 0 : 1,
          extraRuns: extraType === 'wide' ? 1 : 1,
          extraType, isLegalDelivery: false,
        }))
        const firstRound = await pool.query<{ status: string }>(
          `SELECT status FROM prediction_rounds WHERE match_id=$1 AND target_over=1`, [fixture.matchId],
        )
        assert.equal(firstRound.rows[0].status, 'locked')
        const current = await predictions.getCurrentPrediction(fixture.matchKey, fixture.userIds[1])
        assert.equal(current.opportunity?.over, 2)
        await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: fixture.userIds[1], innings: 1, over: 2, bucket: '11+' })
        await assert.rejects(
          predictions.submitPrediction({ matchKey: fixture.matchKey, userId: fixture.userIds[2], innings: 1, over: 1, bucket: '0-5' }),
          (error: unknown) => Boolean(error && typeof error === 'object' && 'status' in error && error.status === 409),
        )
      }
    })

    await suite.test('concurrent submission and first delivery serialize at the match lock', async () => {
      const fixture = await createFixture()
      const result = await Promise.allSettled([
        predictions.submitPrediction({ matchKey: fixture.matchKey, userId: fixture.userIds[0], innings: 1, over: 1, bucket: '0-5' }),
        engine.ingestDelivery(event(fixture.matchKey, { batterRuns: 0, extraRuns: 1, extraType: 'wide', isLegalDelivery: false })),
      ])
      assert.equal(result[1].status, 'fulfilled')
      const prediction = result[0]
      const round = await pool.query<{ status: string; prediction_count: number }>(
        `SELECT r.status,(SELECT count(*)::int FROM predictions p WHERE p.round_id=r.id) AS prediction_count
           FROM prediction_rounds r WHERE r.match_id=$1 AND r.target_over=1`, [fixture.matchId],
      )
      if (prediction.status === 'fulfilled') {
        assert.equal(round.rows[0].status, 'locked')
        assert.equal(round.rows[0].prediction_count, 1)
      } else {
        assert.equal(round.rows.length, 0)
        assert.ok(prediction.reason && typeof prediction.reason === 'object' && 'status' in prediction.reason && prediction.reason.status === 409)
      }
    })

    await suite.test('settles an incomplete over when a successful chase ends the match', async () => {
      const fixture = await createFixture({ target: 1 })
      await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: fixture.userIds[0], innings: 1, over: 1, bucket: '0-5' })
      await engine.ingestDelivery(event(fixture.matchKey))
      const round = await pool.query<{ status: string; actual_runs: number; actual_bucket: string }>(
        'SELECT status,actual_runs,actual_bucket FROM prediction_rounds WHERE match_id=$1', [fixture.matchId],
      )
      assert.deepEqual([round.rows[0].status, round.rows[0].actual_runs, round.rows[0].actual_bucket], ['settled', 1, '0-5'])
    })

    await suite.test('voids an incomplete delivery history instead of manufacturing an over outcome', async () => {
      const fixture = await createFixture()
      await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: fixture.userIds[0], innings: 1, over: 1, bucket: '0-5' })
      const delivered = await engine.ingestDelivery(event(fixture.matchKey, {
        batterRuns: 0, extraRuns: 1, extraType: 'wide', isLegalDelivery: false,
      }))
      const id = await pool.query<{ id: string }>('SELECT id FROM deliveries WHERE match_id=$1', [fixture.matchId])
      await pool.query('UPDATE deliveries SET delivery_in_over=2 WHERE id=$1', [id.rows[0].id])
      await pool.query('UPDATE innings SET is_complete=true WHERE match_id=$1', [fixture.matchId])
      await pool.query("UPDATE matches SET status='completed',active_innings_number=NULL WHERE id=$1", [fixture.matchId])
      await predictions.recoverPredictionRounds()
      const round = await pool.query<{ status: string; actual_runs: number | null; points: number }>(
        `SELECT r.status,r.actual_runs,sum(p.awarded_points)::int AS points FROM prediction_rounds r
         JOIN predictions p ON p.round_id=r.id WHERE r.match_id=$1 GROUP BY r.id`, [fixture.matchId],
      )
      assert.equal(delivered.delivery.overNumber, 1)
      assert.deepEqual([round.rows[0].status, round.rows[0].actual_runs, round.rows[0].points], ['voided', null, 0])
    })

    await suite.test('voids an unstarted target when innings ends and does not expose aggregate-only historical opportunities', async () => {
      const fixture = await createFixture({ legalBalls: 5, oversLimit: 2, target: 1 })
      await predictions.submitPrediction({ matchKey: fixture.matchKey, userId: fixture.userIds[0], innings: 1, over: 2, bucket: '6-10' })
      await engine.ingestDelivery(event(fixture.matchKey))
      const voided = await pool.query<{ status: string; awarded_points: number }>(
        `SELECT r.status,p.awarded_points FROM prediction_rounds r JOIN predictions p ON p.round_id=r.id WHERE r.match_id=$1`,
        [fixture.matchId],
      )
      assert.deepEqual([voided.rows[0].status, voided.rows[0].awarded_points], ['voided', 0])

      const aggregate = await createFixture({ legalBalls: 120, oversLimit: 20 })
      await pool.query('UPDATE innings SET is_complete=true WHERE match_id=$1', [aggregate.matchId])
      await pool.query('UPDATE matches SET active_innings_number=NULL,status=\'completed\' WHERE id=$1', [aggregate.matchId])
      const current = await predictions.getCurrentPrediction(aggregate.matchKey, aggregate.userIds[0])
      assert.equal(current.opportunity, null)
      const rounds = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM prediction_rounds WHERE match_id=$1', [aggregate.matchId])
      assert.equal(rounds.rows[0].count, 0)
    })
  })
}
