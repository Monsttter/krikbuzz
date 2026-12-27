import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from 'node:http'
import test from 'node:test'
import WebSocket from 'ws'
import { assertDedicatedLocalTestUrl } from '../src/utils/test-database-safety'
import { parseCommentaryCursor } from '../src/utils/match-mapping'

const testDatabaseUrl = process.env.KRIKBUZZ_DELIVERY_TEST_DATABASE_URL
if (!testDatabaseUrl) {
  test('commentary and Ask integration tests require KRIKBUZZ_DELIVERY_TEST_DATABASE_URL', { skip: true }, () => undefined)
} else {
  test('commentary and Ask integration suite (dedicated local PostgreSQL only)', async (suite) => {
    const parsed = assertDedicatedLocalTestUrl(testDatabaseUrl)
    assert.equal(parsed.port || '5432', '5433', 'integration database must use the dedicated local PostgreSQL port')
    const dotenvPath = process.env.DOTENV_CONFIG_PATH
    assert.ok(dotenvPath, 'DOTENV_CONFIG_PATH must point to an empty temporary dotenv file')
    assert.notEqual(resolve(dotenvPath), resolve(__dirname, '..', '.env'), 'backend/.env is forbidden')
    assert.equal(statSync(dotenvPath).size, 0, 'temporary dotenv file must be empty')
    process.env.DATABASE_URL = testDatabaseUrl
    const oldJwt = Object.fromEntries(['JWT_SECRET', 'JWT_ISSUER', 'JWT_AUDIENCE', 'JWT_ACCESS_TOKEN_TTL_SECONDS'].map((key) => [key, process.env[key]]))
    const oldAi = Object.fromEntries(['AI_PROVIDER', 'AI_MODERATION_PROVIDER', 'OLLAMA_BASE_URL'].map((key) => [key, process.env[key]]))
    process.env.JWT_SECRET = randomBytes(48).toString('base64url')
    process.env.JWT_ISSUER = 'krikbuzz-commentary-test'
    process.env.JWT_AUDIENCE = 'krikbuzz-commentary-test-client'
    process.env.JWT_ACCESS_TOKEN_TTL_SECONDS = '900'
    process.env.AI_PROVIDER = 'ollama'
    process.env.AI_MODERATION_PROVIDER = 'ollama'
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:11434'

    const [{ pool }, engine, repository, jwt, appModule, busModule, commentaryBusModule, gatewayModule, configModule] = await Promise.all([
      import('../src/config/database'), import('../src/services/delivery-ingestion.service'), import('../src/repositories/match.repository'),
      import('../src/auth/jwt'), import('../src/app'), import('../src/realtime/committed-delivery-bus'),
      import('../src/realtime/committed-commentary-bus'), import('../src/websocket/live-match-websocket-server'), import('../src/websocket/config'),
    ])
    const matchIds: string[] = []
    const teamIds: string[] = []
    const userIds: string[] = []
    let competitionId: string | null = null
    let userId: string | null = null
    suite.after(async () => {
      if (matchIds.length) await pool.query('DELETE FROM matches WHERE id=ANY($1::uuid[])', [matchIds]).catch(() => undefined)
      if (userIds.length) await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [userIds]).catch(() => undefined)
      if (teamIds.length) await pool.query('DELETE FROM teams WHERE id=ANY($1::uuid[])', [teamIds]).catch(() => undefined)
      if (competitionId) await pool.query('DELETE FROM competitions WHERE id=$1', [competitionId]).catch(() => undefined)
      await pool.end()
      for (const [key, value] of Object.entries({ ...oldJwt, ...oldAi })) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value as string
      }
    })

    const suffix = randomUUID().replaceAll('-', '').slice(0, 9).toLowerCase()
    const competition = await pool.query<{ id: string }>('INSERT INTO competitions(name) VALUES($1) RETURNING id', [`Commentary integration ${suffix}`])
    competitionId = competition.rows[0].id
    const teamA = await pool.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`C${suffix}`, `Commentary home ${suffix}`, 'Home'])
    teamIds.push(teamA.rows[0].id)
    const teamB = await pool.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`D${suffix}`, `Commentary away ${suffix}`, 'Away'])
    teamIds.push(teamB.rows[0].id)
    const teams = [teamA, teamB] as const
    async function fixture(label: string): Promise<{ id: string; key: string }> {
      const key = `commentary-test-${label}-${suffix}`
      const client = await pool.connect()
      let matchId: string | null = null
      try {
        await client.query('BEGIN')
        const match = await client.query<{ id: string }>(`INSERT INTO matches(external_key,competition_id,team_a_id,team_b_id,format,status,data_kind,total_overs,active_innings_number)
          VALUES($1,$2,$3,$4,'T20','live','simulated',2,NULL) RETURNING id`, [key, competition.rows[0].id, teams[0].rows[0].id, teams[1].rows[0].id])
        matchId = match.rows[0].id
        matchIds.push(matchId)
        await client.query(`INSERT INTO innings(match_id,innings_number,batting_team_id,bowling_team_id,runs,wickets,legal_balls_bowled,overs_limit,
          extras_wides,extras_no_balls,extras_byes,extras_leg_byes,is_complete,target_runs)
          VALUES($1,1,$2,$3,9,0,6,2,0,0,0,0,true,NULL),
                ($1,2,$3,$2,0,0,0,2,0,0,0,0,false,10)`, [matchId, teams[0].rows[0].id, teams[1].rows[0].id])
        await client.query('UPDATE matches SET active_innings_number=2 WHERE id=$1', [matchId])
        await client.query('COMMIT')
        return { id: matchId, key }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      } finally { client.release() }
    }
    const primary = await fixture('primary')
    const isolated = await fixture('isolated')
    const analytical = await fixture('analytical')
    const user = await pool.query<{ id: string }>(`INSERT INTO users(email,display_name,password_hash) VALUES($1,$2,'integration-test-hash') RETURNING id`, [`${suffix}@commentary.test`, `Commentary Test ${suffix}`])
    userId = user.rows[0].id
    userIds.push(userId)
    const token = jwt.issueAccessToken(user.rows[0].id, jwt.loadJwtConfig())
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` }
    const rateUser = await pool.query<{ id: string }>(`INSERT INTO users(email,display_name,password_hash) VALUES($1,$2,'integration-test-hash') RETURNING id`, [`rate-${suffix}@commentary.test`, `Rate Test ${suffix}`])
    userIds.push(rateUser.rows[0].id)
    const rateHeaders = { 'content-type': 'application/json', authorization: `Bearer ${jwt.issueAccessToken(rateUser.rows[0].id, jwt.loadJwtConfig())}` }
    const aiUser = await pool.query<{ id: string }>(`INSERT INTO users(email,display_name,password_hash) VALUES($1,$2,'integration-test-hash') RETURNING id`, [`ai-${suffix}@commentary.test`, `AI Test ${suffix}`])
    userIds.push(aiUser.rows[0].id)
    const aiHeaders = { 'content-type': 'application/json', authorization: `Bearer ${jwt.issueAccessToken(aiUser.rows[0].id, jwt.loadJwtConfig())}` }


    function event(key: string, idempotencyKey = randomUUID()) {
      return { matchKey: key, inningsNumber: 2, idempotencyKey, batterRuns: 1, extraRuns: 0, extraType: null,
        isLegalDelivery: true, occurredAt: '2026-12-27T12:00:00.000Z' }
    }
    async function waitFor(predicate: () => Promise<boolean>, label: string): Promise<void> {
      const end = Date.now() + 4_000
      while (Date.now() < end) { if (await predicate()) return; await new Promise((resolveWait) => setTimeout(resolveWait, 20)) }
      assert.fail(`Timed out waiting for ${label}`)
    }

    await suite.test('delivery and job marker commit atomically; retries are canonical; delayed inference is off the delivery path; recovery is bounded', async () => {
      const firstEvent = event(primary.key)
      const first = await engine.ingestDelivery(firstEvent)
      assert.equal(first.duplicate, false)
      const firstRows = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM commentary_jobs WHERE match_id=$1', [primary.id])
      assert.equal(Number(firstRows.rows[0].count), 1)
      assert.equal((await engine.ingestDelivery(firstEvent)).duplicate, true)
      assert.equal(Number((await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM deliveries WHERE match_id=$1', [primary.id])).rows[0].count), 1)

      await pool.query('UPDATE matches SET last_delivery_sequence=0 WHERE id=$1', [primary.id])
      const failedSequenceEvent = event(primary.key)
      await assert.rejects(engine.ingestDelivery(failedSequenceEvent), /duplicate key|unique/i)
      assert.equal(Number((await pool.query<{ last_delivery_sequence: string }>('SELECT last_delivery_sequence::text FROM matches WHERE id=$1', [primary.id])).rows[0].last_delivery_sequence), 0)
      assert.equal(Number((await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM commentary_jobs WHERE match_id=$1', [primary.id])).rows[0].count), 1)
      assert.equal(Number((await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM deliveries WHERE match_id=$1 AND idempotency_key=$2', [primary.id, failedSequenceEvent.idempotencyKey])).rows[0].count), 0)
      await pool.query('UPDATE matches SET last_delivery_sequence=1 WHERE id=$1', [primary.id])

      let providerStarted = false
      let releaseProvider!: () => void
      const secondEvent = event(primary.key)
      const commentaryBus = new commentaryBusModule.CommittedCommentaryBus()
      let delayedOnce = false
      const worker = new (await import('../src/services/commentary-worker')).CommentaryWorker({ repository, commentaryBus,
        provider: { async generate() { providerStarted = true; if (!delayedOnce) { delayedOnce = true; await new Promise<void>((resolveProvider) => { releaseProvider = resolveProvider }) } return { status: 'ok', response: '0' } } } })
      worker.start()
      try {
        const second = await engine.ingestDelivery(secondEvent)
        assert.equal(second.delivery.sequence, 2)
        assert.equal(Number((await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM deliveries WHERE match_id=$1', [primary.id])).rows[0].count), 2)
        await waitFor(async () => providerStarted, 'delayed inference to start after committed delivery')
        assert.equal(Number((await pool.query<{ runs: number }>('SELECT runs FROM innings WHERE match_id=$1 AND innings_number=2', [primary.id])).rows[0].runs), 2)
        releaseProvider()
        await waitFor(async () => Number((await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM commentary_entries ce JOIN deliveries d ON d.id=ce.delivery_id WHERE d.match_id=$1`, [primary.id])).rows[0].count) >= 2, 'commentary entries')
      } finally { releaseProvider?.(); await worker.stop() }
      const persisted = await pool.query<{ source: string; ai_generated: boolean }>(`SELECT ce.source,ce.ai_generated FROM commentary_entries ce JOIN deliveries d ON d.id=ce.delivery_id WHERE d.match_id=$1 ORDER BY d.sequence_no`, [primary.id])
      assert.deepEqual(persisted.rows.map((row) => row.source), ['ai_assisted_template', 'ai_assisted_template'])
      assert.equal(persisted.rows.every((row) => row.ai_generated), true)
      assert.equal(Number((await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM commentary_jobs WHERE match_id=$1', [primary.id])).rows[0].count), 0)
      assert.equal((await engine.ingestDelivery(secondEvent)).duplicate, true)
      assert.equal(Number((await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM commentary_entries ce JOIN deliveries d ON d.id=ce.delivery_id WHERE d.match_id=$1', [primary.id])).rows[0].count), 2)
      assert.equal(Number((await pool.query<{ runs: number }>('SELECT runs FROM innings WHERE match_id=$1 AND innings_number=2', [primary.id])).rows[0].runs), 2)

      const historical = await engine.ingestDelivery(event(primary.key))
      assert.equal(historical.delivery.sequence, 3)
      const recoveryWorker = new (await import('../src/services/commentary-worker')).CommentaryWorker({ repository,
        provider: { async generate() { return { status: 'ok', response: '0' } } } })
      try {
        recoveryWorker.start()
        await waitFor(async () => Number((await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM commentary_entries ce JOIN deliveries d ON d.id=ce.delivery_id WHERE d.match_id=$1`, [primary.id])).rows[0].count) === 3, 'startup recovery of a recent pending job')
      } finally { await recoveryWorker.stop() }
      const newestCommentary = await repository.getCommentary(primary.key, null, 2)
      assert.deepEqual(newestCommentary.items.map((item) => item.deliverySequence), [3, 2])
      assert.equal(newestCommentary.hasMore, true)
      assert.equal(newestCommentary.items[0]?.delivery?.notation, '1.3')
      assert.equal(newestCommentary.items[0]?.delivery?.attempt, 3)
      const olderCursor = parseCommentaryCursor(newestCommentary.nextCursor ?? '')
      assert.ok(olderCursor)
      const olderCommentary = await repository.getCommentary(primary.key, olderCursor, 2)
      assert.deepEqual(olderCommentary.items.map((item) => item.deliverySequence), [1])
      assert.equal(olderCommentary.hasMore, false)
      const oldDelivery = await engine.ingestDelivery(event(primary.key))
      assert.equal(oldDelivery.delivery.sequence, 4)
      const oldJob = await pool.query<{ delivery_id: string }>('SELECT delivery_id FROM commentary_jobs WHERE match_id=$1 ORDER BY created_at DESC LIMIT 1', [primary.id])
      await pool.query('UPDATE commentary_jobs SET created_at=now()-interval \'16 minutes\' WHERE delivery_id=$1', [oldJob.rows[0].delivery_id])
      await repository.findPendingCommentaryJobs(20)
      assert.equal(Number((await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM commentary_jobs WHERE delivery_id=$1', [oldJob.rows[0].delivery_id])).rows[0].count), 0)
      assert.equal(Number((await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM commentary_entries ce JOIN deliveries d ON d.id=ce.delivery_id WHERE d.match_id=$1', [primary.id])).rows[0].count), 3)
    })

    await suite.test('invalid inference falls back, failed jobs are marked, and Ask is authenticated and match-scoped', async () => {
      const deterministicCount = async () => Number((await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM commentary_entries ce JOIN deliveries d ON d.id=ce.delivery_id WHERE d.match_id=$1 AND ce.source='deterministic'`, [primary.id])).rows[0].count)
      const deterministicBefore = await deterministicCount()
      const badWorker = new (await import('../src/services/commentary-worker')).CommentaryWorker({ repository,
        provider: { async generate() { return { status: 'ok', response: 'The batter hits it through covers for 99 runs.' } } } })
      try {
        badWorker.start()
        await engine.ingestDelivery(event(primary.key))
        await waitFor(async () => await deterministicCount() === deterministicBefore + 1, 'deterministic fallback persistence')
      } finally { await badWorker.stop() }
      const unavailableWorker = new (await import('../src/services/commentary-worker')).CommentaryWorker({ repository,
        provider: { async generate() { return { status: 'unavailable' } } } })
      try {
        unavailableWorker.start()
        await engine.ingestDelivery(event(primary.key))
        await waitFor(async () => await deterministicCount() === deterministicBefore + 2, 'unavailable inference fallback')
      } finally { await unavailableWorker.stop() }
      const failedEvent = await engine.ingestDelivery(event(primary.key))
      await pool.query('UPDATE deliveries SET innings_runs_after=NULL, innings_wickets_after=NULL, legal_balls_after=NULL WHERE match_id=$1 AND sequence_no=$2', [primary.id, failedEvent.delivery.sequence])
      const failedWorker = new (await import('../src/services/commentary-worker')).CommentaryWorker({ repository, provider: null })
      try {
        failedWorker.start()
        await waitFor(async () => Boolean((await pool.query<{ failed_at: Date | null }>('SELECT failed_at FROM commentary_jobs WHERE match_id=$1 AND delivery_id=(SELECT id FROM deliveries WHERE match_id=$1 AND sequence_no=$2)', [primary.id, failedEvent.delivery.sequence])).rows[0]?.failed_at), 'failed job marker')
      } finally { await failedWorker.stop() }

      const server = createServer(appModule.default)
      await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
      const address = server.address(); assert.ok(address && typeof address === 'object')
      const base = `http://127.0.0.1:${address.port}`
      try {
      const guest = await fetch(`${base}/api/matches/${primary.key}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'What is the current score?' }) })
      assert.equal(guest.status, 401)
      const invalid = await fetch(`${base}/api/matches/${primary.key}/ask`, { method: 'POST', headers, body: JSON.stringify({ question: '' }) })
      assert.equal(invalid.status, 400)
      const unknown = await fetch(`${base}/api/matches/not-a-real-match/ask`, { method: 'POST', headers, body: JSON.stringify({ question: 'What is the score?' }) })
      assert.equal(unknown.status, 404)
      const score = await fetch(`${base}/api/matches/${primary.key}/ask`, { method: 'POST', headers, body: JSON.stringify({ question: 'What is the current score?' }) })
      const scoreJson = await score.json() as Record<string, unknown>
      assert.equal(score.status, 200)
      assert.match(String(scoreJson.answer), /7\/0 after 1\.1 overs/)
      assert.equal(scoreJson.matchKey, primary.key)
      assert.equal('email' in scoreJson, false)
      const otherScore = await fetch(`${base}/api/matches/${isolated.key}/ask`, { method: 'POST', headers: rateHeaders, body: JSON.stringify({ question: 'What is the current score?' }) })
      assert.match(String((await otherScore.json() as Record<string, unknown>).answer), /0\/0 after 0\.0 overs/)
      const chase = await fetch(`${base}/api/matches/${primary.key}/ask`, { method: 'POST', headers, body: JSON.stringify({ question: 'How many runs are needed and how many balls remain?' }) })
      assert.match(String((await chase.json() as Record<string, unknown>).answer), /3 runs from 5 legal balls/)
      const currentRate = await fetch(`${base}/api/matches/${primary.key}/ask`, { method: 'POST', headers, body: JSON.stringify({ question: 'What is the current run rate?' }) })
      assert.match(String((await currentRate.json() as Record<string, unknown>).answer), /6\.00/)
      const requiredRate = await fetch(`${base}/api/matches/${primary.key}/ask`, { method: 'POST', headers, body: JSON.stringify({ question: 'What is the required run rate?' }) })
      assert.match(String((await requiredRate.json() as Record<string, unknown>).answer), /3\.60/)
      const partialEvent = await engine.ingestDelivery(event(isolated.key))
      assert.equal(partialEvent.delivery.sequence, 1)
      await pool.query('UPDATE matches SET last_delivery_sequence=2 WHERE id=$1', [isolated.id])
      const incompleteHistory = await fetch(`${base}/api/matches/${isolated.key}/ask`, { method: 'POST', headers, body: JSON.stringify({ question: 'Is the delivery history complete?' }) })
      assert.match(String((await incompleteHistory.json() as Record<string, unknown>).answer), /incomplete: 1 deliveries/)
      const unavailableOver = await fetch(`${base}/api/matches/${isolated.key}/ask`, { method: 'POST', headers, body: JSON.stringify({ question: 'Summarize the last over.' }) })
      assert.match(String((await unavailableOver.json() as Record<string, unknown>).answer), /complete delivery history is not available/)
      for (let index = 0; index < 7; index += 1) {
        const allowed = await fetch(`${base}/api/matches/${primary.key}/ask`, { method: 'POST', headers: rateHeaders, body: JSON.stringify({ question: 'What is the format?' }) })
        assert.equal(allowed.status, 200)
      }
      const limited = await fetch(`${base}/api/matches/${primary.key}/ask`, { method: 'POST', headers: rateHeaders, body: JSON.stringify({ question: 'What is the format?' }) })
      assert.equal(limited.status, 429)
      } finally { await new Promise<void>((resolveClose) => server.close(() => resolveClose())) }
    })

    await suite.test('mocked analytical Ask uses stored observations; commentary WebSocket is match-local and does not advance cursors', async () => {
      const firstAnalyticalDelivery = await engine.ingestDelivery(event(analytical.key))
      const secondAnalyticalDelivery = await engine.ingestDelivery(event(analytical.key))
      assert.deepEqual([firstAnalyticalDelivery.delivery.sequence, secondAnalyticalDelivery.delivery.sequence], [1, 2])
      const originalFetch = globalThis.fetch
      let mockProviderFails = false
      let mockedObservations: Record<string, unknown> | null = null
      globalThis.fetch = async (input, init) => {
        if (!String(input).includes('/api/generate')) return originalFetch(input, init)
        if (mockProviderFails) return new Response('', { status: 503 })
        const request = JSON.parse(String(init?.body)) as { prompt?: string }
        const factsJson = request.prompt?.split('MATCH FACTS JSON:\n')[1]?.split('\n\nQUESTION')[0]
        if (factsJson) mockedObservations = (JSON.parse(factsJson) as { observations?: Record<string, unknown> }).observations ?? null
        return new Response(JSON.stringify({ response: 'The recent window is above the pace required by the chase.', done: true }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      try {
        const server = createServer(appModule.default)
        await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
        const address = server.address(); assert.ok(address && typeof address === 'object')
        try {
          const response = await fetch(`http://127.0.0.1:${address.port}/api/matches/${analytical.key}/ask`, { method: 'POST', headers: aiHeaders, body: JSON.stringify({ question: 'Does the recent scoring pace look adequate for this chase?' }) })
          const responseBody = await response.text()
          assert.equal(response.status, 200, `Expected mocked analytical Ask to succeed; response body: ${responseBody}`)
          const capturedObservations = mockedObservations as Record<string, unknown> | null
          assert.ok(capturedObservations, 'mocked Ollama request must contain stored analytical observations')
          assert.equal(capturedObservations.recentSampleTotalRuns, 2)
          assert.equal(capturedObservations.recentSampleLegalBalls, 2)
          assert.equal(capturedObservations.recentRunRatePerOver, 6)
          assert.equal(capturedObservations.requiredRunRatePerOver, 4.8)
          const grounded = JSON.parse(responseBody) as { source: string; answer: string }
          assert.equal(grounded.source, 'ai')
          assert.match(grounded.answer, /2 total runs across 2 legal balls, a scoring rate of 6\.00 runs per over, above the required run rate of 4\.80 runs per over/)
          mockProviderFails = true
          const unavailable = await fetch(`http://127.0.0.1:${address.port}/api/matches/${analytical.key}/ask`, { method: 'POST', headers: aiHeaders, body: JSON.stringify({ question: 'Does the recent scoring pace look adequate for this chase?' }) })
          const unavailableBody = await unavailable.text()
          assert.equal(unavailable.status, 503, `Expected mocked provider failure to return 503; response body: ${unavailableBody}`)
        } finally { await new Promise<void>((resolveClose) => server.close(() => resolveClose())) }
      } finally { globalThis.fetch = originalFetch }

      const deliveryBus = new busModule.CommittedDeliveryBus()
      const commentaryBus = new commentaryBusModule.CommittedCommentaryBus()
      const server = createServer()
      const gateway = new gatewayModule.LiveMatchWebSocketServer(server, {
        async getReplayBoundary(matchId: string) { return { matchId, lastSequence: 0 } },
        async getBallsThrough() { return { balls: [], hasMore: false } },
        async getBalls(matchId: string) { return { balls: [], lastSequence: 0, hasMore: false, matchId } as never },
      }, configModule.loadWebSocketConfig({ WS_RECONCILE_INTERVAL_MS: '0' }), deliveryBus, new (await import('../src/realtime/committed-chat-bus')).CommittedChatBus(), commentaryBus)
      await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
      const port = (server.address() as import('node:net').AddressInfo).port
      let a: WebSocket | null = null
      let b: WebSocket | null = null
      try {
      const socketA = a = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${primary.key}&since=0`)
      const socketB = b = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${isolated.key}&since=0`)
      const receivedA: Array<Record<string, unknown>> = []; const receivedB: Array<Record<string, unknown>> = []
      socketA.on('message', (value) => receivedA.push(JSON.parse(value.toString()) as Record<string, unknown>))
      socketB.on('message', (value) => receivedB.push(JSON.parse(value.toString()) as Record<string, unknown>))
      await Promise.all([new Promise<void>((resolveOpen) => socketA.once('open', resolveOpen)), new Promise<void>((resolveOpen) => socketB.once('open', resolveOpen))])
      await waitFor(async () => receivedA.some((m) => m.type === 'replay_complete') && receivedB.some((m) => m.type === 'replay_complete'), 'both WebSocket replay boundaries')
      commentaryBus.publish({ matchKey: primary.key, item: { id: randomUUID(), entryType: 'delivery', text: 'Dot ball. Score 7/0 after 1.1 overs.', aiGenerated: false, source: 'deterministic', occurredAt: new Date().toISOString(), deliverySequence: 7, delivery: null } })
      await waitFor(async () => receivedA.some((m) => m.type === 'commentary'), 'the match-local commentary frame')
      await new Promise((resolveTick) => setTimeout(resolveTick, 30))
      assert.equal(receivedB.some((m) => m.type === 'commentary'), false)
      assert.equal(receivedA.filter((m) => m.type === 'commentary').length, 1)
      assert.equal(receivedA.some((m) => m.type === 'ball' || m.type === 'chat_message'), false)
      assert.equal((receivedA.find((m) => m.type === 'replay_complete')?.throughSequence), 0)
      } finally {
        a?.terminate(); b?.terminate(); await gateway.close()
        if (server.listening) await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
      }
    })
  })
}
