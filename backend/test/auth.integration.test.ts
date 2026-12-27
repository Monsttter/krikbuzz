import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import jwt from 'jsonwebtoken'
import { assertDedicatedLocalTestUrl } from '../src/utils/test-database-safety'

const testDatabaseUrl = process.env.KRIKBUZZ_DELIVERY_TEST_DATABASE_URL
if (!testDatabaseUrl) {
  test('authentication integration tests require KRIKBUZZ_DELIVERY_TEST_DATABASE_URL', { skip: true }, () => undefined)
} else {
  test('authentication and admin controls integration suite (dedicated local database only)', async (suite) => {
    const parsed = assertDedicatedLocalTestUrl(testDatabaseUrl)
    assert.equal(parsed.port || '5432', '5433', 'integration database must use local PostgreSQL port 5433')
    const dotenvPath = process.env.DOTENV_CONFIG_PATH
    assert.ok(dotenvPath, 'DOTENV_CONFIG_PATH must point to an empty temporary dotenv file')
    assert.notEqual(resolve(dotenvPath), resolve(__dirname, '..', '.env'), 'backend/.env is forbidden')
    assert.equal(statSync(dotenvPath).size, 0, 'temporary dotenv file must be empty')
    process.env.DATABASE_URL = testDatabaseUrl
    process.env.JWT_SECRET = randomBytes(48).toString('base64url')
    process.env.JWT_ISSUER = 'krikbuzz-api-test'
    process.env.JWT_AUDIENCE = 'krikbuzz-client-test'
    process.env.JWT_ACCESS_TOKEN_TTL_SECONDS = '900'
    process.env.SIMULATOR_ENABLED = 'true'
    process.env.SIMULATOR_DELIVERY_INTERVAL_MS = '250'

    const originalRandom = Math.random
    Math.random = () => 0
    const [{ default: app }, { pool }, users, password, jwtTools, simulatorModule] = await Promise.all([
      import('../src/app'),
      import('../src/config/database'),
      import('../src/auth/user.repository'),
      import('../src/auth/password'),
      import('../src/auth/jwt'),
      import('../src/simulator/simulator.service'),
    ])
    Math.random = originalRandom
    const server = createServer(app)
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const base = `http://127.0.0.1:${address.port}`
    const createdIds: string[] = []
    suite.after(async () => {
      if (createdIds.length) await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [createdIds])
      if (server.listening) await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
      await pool.end()
    })

    async function request(path: string, method = 'GET', body?: unknown, token?: string): Promise<Response> {
      return fetch(`${base}${path}`, {
        method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    }
    const email = `  FAn-${randomUUID()}@Example.COM `
    const normalizedEmail = email.trim().toLowerCase()
    const displayName = 'Phase Four Fan'
    const userPassword = 'secure cricket password 🏏'
    let userToken = ''
    let userId = ''
    let adminToken = ''

    await suite.test('signup normalizes email, stores only a password hash and rejects duplicates/privileged fields', async () => {
      const response = await request('/api/auth/signup', 'POST', { email, displayName, password: userPassword })
      assert.equal(response.status, 201)
      const body = await response.json() as { user: { id: string; email: string; role: string; passwordHash?: string }; accessToken: string; expiresIn: number }
      userToken = body.accessToken; userId = body.user.id; createdIds.push(userId)
      assert.deepEqual(Object.keys(body.user).sort(), ['createdAt', 'displayName', 'email', 'id', 'role'])
      assert.equal(body.user.email, normalizedEmail)
      assert.equal(body.user.role, 'user')
      assert.equal(body.user.passwordHash, undefined)
      assert.equal(body.expiresIn, 900)
      const row = await pool.query<{ email: string; password_hash: string }>('SELECT email,password_hash FROM users WHERE id=$1', [userId])
      assert.equal(row.rows[0].email, normalizedEmail)
      assert.match(row.rows[0].password_hash, /^\$scrypt\$/)
      assert.equal(row.rows[0].password_hash.includes(userPassword), false)
      assert.equal(await password.verifyPassword(userPassword, row.rows[0].password_hash), true)
      const duplicate = await request('/api/auth/signup', 'POST', { email, displayName, password: userPassword })
      assert.equal(duplicate.status, 409)
      const escalation = await request('/api/auth/signup', 'POST', { email: `escalate-${randomUUID()}@example.com`, displayName, password: userPassword, role: 'admin' })
      assert.equal(escalation.status, 400)
    })

    await suite.test('concurrent duplicate signup produces one account and one conflict', async () => {
      const concurrentEmail = `concurrent-${randomUUID()}@example.com`
      const results = await Promise.all([
        request('/api/auth/signup', 'POST', { email: concurrentEmail, displayName, password: userPassword }),
        request('/api/auth/signup', 'POST', { email: concurrentEmail, displayName, password: userPassword }),
      ])
      assert.deepEqual(results.map((response) => response.status).sort(), [201, 409])
      const record = await pool.query<{ id: string }>('SELECT id::text AS id FROM users WHERE email=$1', [concurrentEmail])
      assert.equal(record.rows.length, 1)
      createdIds.push(record.rows[0].id)
    })

    await suite.test('login and current-user validation reject missing, invalid, expired, tampered and inactive tokens', async () => {
      const login = await request('/api/auth/login', 'POST', { email, password: userPassword })
      assert.equal(login.status, 200)
      const loginBody = await login.json() as { accessToken: string; user: { id: string } }
      assert.deepEqual(Object.keys(loginBody.user).sort(), ['createdAt', 'displayName', 'email', 'id', 'role'])
      assert.equal(loginBody.user.id, userId)
      userToken = loginBody.accessToken
      assert.equal((await request('/api/auth/login', 'POST', { email, password: 'incorrect cricket password' })).status, 401)
      assert.equal((await request('/api/auth/login', 'POST', { email: `unknown-${randomUUID()}@example.com`, password: userPassword })).status, 401)
      const current = await request('/api/auth/me', 'GET', undefined, userToken)
      assert.equal(current.status, 200)
      const currentBody = await current.json() as { user: Record<string, unknown> }
      assert.deepEqual(Object.keys(currentBody.user).sort(), ['createdAt', 'displayName', 'email', 'id', 'role'])
      assert.equal(currentBody.user.email, normalizedEmail)
      assert.equal('passwordHash' in currentBody.user, false)
      assert.equal((await request('/api/auth/me')).status, 401)
      assert.equal((await request('/api/auth/me', 'GET', undefined, 'not.a.valid.jwt')).status, 401)
      const config = jwtTools.loadJwtConfig()
      const expired = jwt.sign({ iat: Math.floor(Date.now() / 1_000) - 100 }, config.secret, {
        algorithm: 'HS256', subject: userId, issuer: config.issuer, audience: config.audience, expiresIn: 1,
      })
      assert.equal((await request('/api/auth/me', 'GET', undefined, expired)).status, 401)
      const tampered = `${userToken.slice(0, -1)}${userToken.endsWith('x') ? 'y' : 'x'}`
      assert.equal((await request('/api/auth/me', 'GET', undefined, tampered)).status, 401)
      await pool.query('UPDATE users SET is_active=false WHERE id=$1', [userId])
      assert.equal((await request('/api/auth/me', 'GET', undefined, userToken)).status, 401)
      await pool.query('UPDATE users SET is_active=true WHERE id=$1', [userId])
    })

    await suite.test('server-side admin role protects simulation controls; valid admin stop and invalid request behave safely', async () => {
      assert.equal((await request('/api/admin/simulate', 'POST', { action: 'stop' })).status, 401)
      assert.equal((await request('/api/admin/simulate', 'POST', { action: 'stop' }, userToken)).status, 403)
      const adminEmail = `operator-${randomUUID()}@example.com`
      const passwordHash = await password.hashPassword(userPassword)
      const admin = await users.createUser({ email: adminEmail, displayName: 'Test Operator', passwordHash, role: 'admin' })
      createdIds.push(admin.id)
      const login = await request('/api/auth/login', 'POST', { email: adminEmail, password: userPassword })
      assert.equal(login.status, 200)
      const adminLogin = await login.json() as { accessToken: string; user: Record<string, unknown> }
      adminToken = adminLogin.accessToken
      assert.deepEqual(Object.keys(adminLogin.user).sort(), ['createdAt', 'displayName', 'email', 'id', 'role'])
      assert.equal((await request('/api/admin/simulate', 'POST', { action: 'reset' }, adminToken)).status, 400)
      const controlBefore = await pool.query<{ current_match_id: string | null; next_match_number: number }>(
        'SELECT current_match_id,next_match_number FROM simulator_control WHERE singleton=true',
      )
      const suffix = randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()
      const fixtureKey = `auth-sim-test-${suffix.toLowerCase()}`
      const client = await pool.connect()
      let fixtureMatchId = ''
      let fixtureCompetitionId = ''
      let fixtureTeams: string[] = []
      try {
        await client.query('BEGIN')
        const competition = await client.query<{ id: string }>('INSERT INTO competitions(name) VALUES($1) RETURNING id', [`Auth Simulator ${suffix}`])
        fixtureCompetitionId = competition.rows[0].id
        const teamA = await client.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`U${suffix}`, `Auth Bat ${suffix}`, 'Bat'])
        const teamB = await client.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`V${suffix}`, `Auth Bowl ${suffix}`, 'Bowl'])
        fixtureTeams = [teamA.rows[0].id, teamB.rows[0].id]
        const match = await client.query<{ id: string }>(
          `INSERT INTO matches(external_key,competition_id,team_a_id,team_b_id,format,status,data_kind,total_overs,
             active_innings_number,simulator_managed,simulator_match_number)
           VALUES($1,$2,$3,$4,'T20','live','simulated',20,1,true,1000000000) RETURNING id`,
          [fixtureKey, fixtureCompetitionId, ...fixtureTeams],
        )
        fixtureMatchId = match.rows[0].id
        await client.query(`INSERT INTO innings(match_id,innings_number,batting_team_id,bowling_team_id,runs,wickets,
          legal_balls_bowled,target_runs,overs_limit,extras_wides,extras_no_balls,extras_byes,extras_leg_byes,is_complete)
          VALUES($1,1,$2,$3,0,0,0,NULL,20,0,0,0,0,false)`, [fixtureMatchId, ...fixtureTeams])
        await client.query('UPDATE simulator_control SET current_match_id=$1,next_match_number=1000000001 WHERE singleton=true', [fixtureMatchId])
        await client.query('COMMIT')

        const waitForSequence = async (target: number) => {
          const deadline = Date.now() + 5_000
          while (Date.now() < deadline) {
            const row = await pool.query<{ last_delivery_sequence: string }>('SELECT last_delivery_sequence::text FROM matches WHERE id=$1', [fixtureMatchId])
            if (Number(row.rows[0].last_delivery_sequence) >= target) return
            await new Promise<void>((resolveTick) => setTimeout(resolveTick, 20))
          }
          assert.fail(`admin simulator did not reach sequence ${target}`)
        }
        const started = await request('/api/admin/simulate', 'POST', { action: 'start' }, adminToken)
        assert.equal(started.status, 202)
        await waitForSequence(1)
        const stopped = await request('/api/admin/simulate', 'POST', { action: 'stop' }, adminToken)
        assert.equal(stopped.status, 200)
        const afterStop = Number((await pool.query<{ last_delivery_sequence: string }>('SELECT last_delivery_sequence::text FROM matches WHERE id=$1', [fixtureMatchId])).rows[0].last_delivery_sequence)
        await new Promise<void>((resolveTick) => setTimeout(resolveTick, 600))
        assert.equal(Number((await pool.query<{ last_delivery_sequence: string }>('SELECT last_delivery_sequence::text FROM matches WHERE id=$1', [fixtureMatchId])).rows[0].last_delivery_sequence), afterStop)
        const step = await request('/api/admin/simulate', 'POST', { action: 'step' }, adminToken)
        assert.equal(step.status, 200)
        assert.equal((await step.json() as { simulatorStatus: string }).simulatorStatus, 'stopped')
        assert.equal(Number((await pool.query<{ last_delivery_sequence: string }>('SELECT last_delivery_sequence::text FROM matches WHERE id=$1', [fixtureMatchId])).rows[0].last_delivery_sequence), afterStop + 1)
        const restarted = await request('/api/admin/simulate', 'POST', { action: 'start' }, adminToken)
        assert.equal(restarted.status, 202)
        await waitForSequence(afterStop + 2)
        assert.equal((await request('/api/admin/simulate', 'POST', { action: 'stop' }, adminToken)).status, 200)
        const consistent = await pool.query<{ sequence: string; count: number }>(
          `SELECT m.last_delivery_sequence::text AS sequence,count(d.id)::int AS count
             FROM matches m LEFT JOIN deliveries d ON d.match_id=m.id WHERE m.id=$1 GROUP BY m.last_delivery_sequence`, [fixtureMatchId],
        )
        assert.equal(Number(consistent.rows[0].sequence), Number(consistent.rows[0].count))
        assert.deepEqual((await (await request(`/api/matches/${fixtureKey}/balls?since=0&limit=20`)).json() as { balls: Array<{ sequence: number }> }).balls.map((ball) => ball.sequence), [1, 2, 3])
        assert.equal((await request('/api/matches')).status, 200)
      } finally {
        await request('/api/admin/simulate', 'POST', { action: 'stop' }, adminToken).catch(() => undefined)
        await simulatorModule.simulator.stop()
        await client.query('ROLLBACK').catch(() => undefined)
        if (fixtureMatchId) {
          await pool.query('UPDATE simulator_control SET current_match_id=$1,next_match_number=$2 WHERE singleton=true', [controlBefore.rows[0].current_match_id, controlBefore.rows[0].next_match_number])
          await pool.query('DELETE FROM matches WHERE id=$1', [fixtureMatchId])
          if (fixtureTeams.length) await pool.query('DELETE FROM players WHERE team_id=ANY($1::uuid[])', [fixtureTeams])
          if (fixtureTeams.length) await pool.query('DELETE FROM teams WHERE id=ANY($1::uuid[])', [fixtureTeams])
          await pool.query('DELETE FROM competitions WHERE id=$1', [fixtureCompetitionId])
        }
        client.release()
      }
    })

    await suite.test('login rate limiter returns 429 after the per-IP/account allowance', async () => {
      const rateEmail = `rate-${randomUUID()}@example.com`
      const results: number[] = []
      for (let index = 0; index < 9; index += 1) {
        const response = await request('/api/auth/login', 'POST', { email: rateEmail, password: userPassword })
        results.push(response.status)
        if (index === 8) assert.ok(response.headers.get('retry-after'))
      }
      assert.deepEqual(results.slice(0, 8), Array(8).fill(401))
      assert.equal(results[8], 429)
    })
  })
}
