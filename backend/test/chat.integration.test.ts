import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import express from 'express'
import test from 'node:test'
import { assertDedicatedLocalTestUrl } from '../src/utils/test-database-safety'

const testDatabaseUrl = process.env.KRIKBUZZ_DELIVERY_TEST_DATABASE_URL
if (!testDatabaseUrl) {
  test('chat integration tests require KRIKBUZZ_DELIVERY_TEST_DATABASE_URL', { skip: true }, () => undefined)
} else {
  test('persistent chat HTTP integration suite (dedicated local database only)', async (suite) => {
    const parsed = assertDedicatedLocalTestUrl(testDatabaseUrl)
    assert.equal(parsed.port || '5432', '5433', 'integration database must use local PostgreSQL port 5433')
    const dotenvPath = process.env.DOTENV_CONFIG_PATH
    assert.ok(dotenvPath, 'DOTENV_CONFIG_PATH must point to an empty temporary dotenv file')
    assert.notEqual(resolve(dotenvPath), resolve(__dirname, '..', '.env'), 'backend/.env is forbidden')
    assert.equal(statSync(dotenvPath).size, 0, 'temporary dotenv file must be empty')
    process.env.DATABASE_URL = testDatabaseUrl
    const jwtKeys = ['JWT_SECRET', 'JWT_ISSUER', 'JWT_AUDIENCE', 'JWT_ACCESS_TOKEN_TTL_SECONDS'] as const
    const savedJwt = Object.fromEntries(jwtKeys.map((key) => [key, process.env[key]]))
    process.env.JWT_SECRET = randomBytes(48).toString('base64url')
    process.env.JWT_ISSUER = 'krikbuzz-chat-test'
    process.env.JWT_AUDIENCE = 'krikbuzz-chat-client-test'
    process.env.JWT_ACCESS_TOKEN_TTL_SECONDS = '900'

    const [{ pool }, jwtTools, { createChatService }, { createChatRoutes }, { ChatRateLimitStore, createChatRateLimitMiddleware }, { GeminiChatModerationProvider }, { GeminiDecisionsChatModerationProvider }, { OllamaInferenceProvider },
      { CommittedChatBus, committedChatBus }, { default: productionApp }, { handleApiError }] = await Promise.all([
      import('../src/config/database'), import('../src/auth/jwt'), import('../src/services/chat.service'), import('../src/routes/chat.routes'),
      import('../src/middleware/chat-rate-limit'), import('../src/services/gemini-chat-moderation'), import('../src/services/gemini-decisions-moderation'), import('../src/services/ollama-chat-moderation'), import('../src/realtime/committed-chat-bus'), import('../src/app'),
      import('../src/middleware/api-error'),
    ])
    interface Fixture { matchId: string; matchKey: string; teamIds: string[]; competitionId: string; userIds: string[] }
    const fixtures: Fixture[] = []

    async function createFixture(): Promise<Fixture> {
      const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toLowerCase()
      const competition = await pool.query<{ id: string }>('INSERT INTO competitions(name) VALUES($1) RETURNING id', [`Chat test ${suffix}`])
      const teams = await Promise.all([
        pool.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`R${suffix.slice(0, 7)}`, `Chat home ${suffix}`, 'Home']),
        pool.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`S${suffix.slice(0, 7)}`, `Chat away ${suffix}`, 'Away']),
      ])
      const teamIds = teams.map((result) => result.rows[0].id)
      const matchKey = `chat-test-${suffix}`
      const match = await pool.query<{ id: string }>(
        `INSERT INTO matches(external_key,competition_id,team_a_id,team_b_id,format,status,data_kind)
         VALUES($1,$2,$3,$4,'T20','scheduled','simulated') RETURNING id`, [matchKey, competition.rows[0].id, ...teamIds],
      )
      const users: string[] = []
      for (let index = 0; index < 4; index += 1) {
        const user = await pool.query<{ id: string }>(
          `INSERT INTO users(email,display_name,password_hash) VALUES($1,$2,'test-only-hash') RETURNING id`,
          [`${suffix}-${index}@chat.test`, `Chat Fan ${index}`],
        )
        users.push(user.rows[0].id)
      }
      const fixture = { matchId: match.rows[0].id, matchKey, teamIds, competitionId: competition.rows[0].id, userIds: users }
      fixtures.push(fixture)
      return fixture
    }

    const productionServer = createServer(productionApp)
    await new Promise<void>((resolveListen) => productionServer.listen(0, '127.0.0.1', resolveListen))
    const productionAddress = productionServer.address()
    assert.ok(productionAddress && typeof productionAddress === 'object')
    const productionBase = `http://127.0.0.1:${productionAddress.port}`

    const bus = new CommittedChatBus()
    const events: Array<{ matchKey: string; sequence: string }> = []
    bus.subscribe((notice) => { events.push({ matchKey: notice.matchKey, sequence: notice.message.sequence }) })
    const runtimeEvents: Array<{ matchKey: string; sequence: string }> = []
    const unsubscribeRuntime = committedChatBus.subscribe((notice) => { runtimeEvents.push({ matchKey: notice.matchKey, sequence: notice.message.sequence }) })
    const testService = createChatService({
      pool,
      publisher: bus,
      moderationTimeoutMs: 10,
      moderation: { moderate: async ({ text }) => {
        if (text === 'reject') return { status: 'rejected', category: 'inappropriate' }
        if (text === 'offline') return { status: 'unavailable' }
        if (text === 'throws') throw new Error('provider detail must not escape')
        if (text === 'slow') return new Promise(() => undefined)
        return { status: 'approved' }
      } },
    })
    const testApp = express()
    testApp.use(express.json({ limit: '16kb' }))
    testApp.use('/api/matches', createChatRoutes(testService, createChatRateLimitMiddleware(new ChatRateLimitStore())))
    testApp.use(handleApiError)
    const testServer = createServer(testApp)
    await new Promise<void>((resolveListen) => testServer.listen(0, '127.0.0.1', resolveListen))
    const testAddress = testServer.address()
    assert.ok(testAddress && typeof testAddress === 'object')
    const testBase = `http://127.0.0.1:${testAddress.port}`
    suite.after(async () => {
      for (const fixture of fixtures) {
        await pool.query('DELETE FROM chat_messages WHERE match_id=$1', [fixture.matchId])
        await pool.query('DELETE FROM matches WHERE id=$1', [fixture.matchId])
        await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [fixture.userIds])
        await pool.query('DELETE FROM teams WHERE id=ANY($1::uuid[])', [fixture.teamIds])
        await pool.query('DELETE FROM competitions WHERE id=$1', [fixture.competitionId])
      }
      if (testServer.listening) await new Promise<void>((resolveClose) => testServer.close(() => resolveClose()))
      if (productionServer.listening) await new Promise<void>((resolveClose) => productionServer.close(() => resolveClose()))
      unsubscribeRuntime()
      await pool.end()
      for (const key of jwtKeys) {
        const previous = savedJwt[key]
        if (previous === undefined) delete process.env[key]
        else process.env[key] = previous
      }
    })

    function token(userId: string): string { return jwtTools.issueAccessToken(userId, jwtTools.loadJwtConfig()) }
    async function request(base: string, matchKey: string, query = '', body?: unknown, auth?: string): Promise<Response> {
      return fetch(`${base}/api/matches/${encodeURIComponent(matchKey)}/chat${query}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    }

    await suite.test('HTTP history is public, match-isolated, paginated and remains readable after completion', async () => {
      const fixture = await createFixture()
      const response = await request(productionBase, fixture.matchKey)
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), {
        matchKey: fixture.matchKey, messages: [],
        pagination: { limit: 50, after: null, before: null, direction: 'latest', nextCursor: null, hasMore: false },
      })
      assert.equal((await request(productionBase, `${fixture.matchKey}-missing`)).status, 404)
      assert.equal((await request(productionBase, fixture.matchKey, '?after=1&before=2')).status, 400)
      const author = token(fixture.userIds[0])
      const keys = [randomUUID(), randomUUID(), randomUUID()]
      for (let index = 0; index < keys.length; index += 1) {
        const sent = await request(testBase, fixture.matchKey, '', { idempotencyKey: keys[index], text: `approved ${index}` }, author)
        assert.equal(sent.status, 201)
      }
      const page = await request(productionBase, fixture.matchKey, '?limit=2')
      assert.equal(page.status, 200)
      const pageBody = await page.json() as { messages: Array<{ sequence: string; author: Record<string, unknown> }>; pagination: { direction: string; hasMore: boolean; nextCursor: string } }
      assert.deepEqual(pageBody.messages.map((message) => message.sequence), ['2', '3'])
      assert.equal(pageBody.pagination.direction, 'latest')
      assert.equal(pageBody.pagination.hasMore, true)
      assert.equal(pageBody.pagination.nextCursor, '2')
      assert.deepEqual(pageBody.messages[0].author, { displayName: 'Chat Fan 0' })
      assert.equal('email' in pageBody.messages[0].author, false)
      const older = await request(productionBase, fixture.matchKey, `?limit=2&before=${pageBody.pagination.nextCursor}`)
      assert.deepEqual((await older.json() as { messages: Array<{ sequence: string }> }).messages.map((message) => message.sequence), ['1'])
      const incremental = await request(productionBase, fixture.matchKey, '?after=2&limit=5')
      assert.deepEqual((await incremental.json() as { messages: Array<{ sequence: string }> }).messages.map((message) => message.sequence), ['3'])
      await pool.query("UPDATE matches SET status='completed' WHERE id=$1", [fixture.matchId])
      assert.equal((await request(productionBase, fixture.matchKey)).status, 200)
    })

    await suite.test('submission authenticates, validates fields, fails closed by default, and handles moderation results', async () => {
      const fixture = await createFixture()
      const auth = token(fixture.userIds[0])
      const publishedBefore = events.length
      const runtimePublishedBefore = runtimeEvents.length
      const input = { idempotencyKey: randomUUID(), text: 'approved message' }
      assert.equal((await request(testBase, fixture.matchKey, '', input)).status, 401)
      assert.equal((await request(testBase, fixture.matchKey, '', input, 'not.a.valid.token')).status, 401)
      assert.equal((await request(testBase, fixture.matchKey, '', { ...input, authorId: fixture.userIds[1] }, auth)).status, 400)
      assert.equal((await request(testBase, fixture.matchKey, '', { ...input, text: '  ' }, auth)).status, 400)
      assert.equal((await request(testBase, fixture.matchKey, '', { ...input, text: 'x'.repeat(281) }, auth)).status, 400)
      const malformed = await fetch(`${testBase}/api/matches/${fixture.matchKey}/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth}` }, body: '{invalid-json' })
      assert.equal(malformed.status, 400)
      await pool.query('UPDATE users SET is_active=false WHERE id=$1', [fixture.userIds[3]])
      assert.equal((await request(testBase, fixture.matchKey, '', input, token(fixture.userIds[3]))).status, 401)
      await pool.query('UPDATE users SET is_active=true WHERE id=$1', [fixture.userIds[3]])
      assert.equal((await request(productionBase, fixture.matchKey, '', input, auth)).status, 503)
      assert.equal((await request(testBase, `${fixture.matchKey}-missing`, '', input, token(fixture.userIds[1]))).status, 404)

      const rejected = await request(testBase, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'reject' }, auth)
      assert.equal(rejected.status, 422)
      assert.deepEqual(await rejected.json(), { error: 'Message rejected by moderation', category: 'inappropriate' })
      assert.equal((await request(testBase, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'offline' }, auth)).status, 503)
      assert.equal((await request(testBase, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'throws' }, auth)).status, 503)
      assert.equal((await request(testBase, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'slow' }, auth)).status, 503)
      assert.equal((await request(testBase, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'reject' }, auth)).status, 422)
      const history = await request(testBase, fixture.matchKey)
      assert.deepEqual((await history.json() as { messages: unknown[] }).messages, [])
      assert.equal(events.length, publishedBefore, 'rejected or unavailable moderation must not publish')
      assert.equal(events.some((event) => event.matchKey === fixture.matchKey), false)
      assert.equal(runtimeEvents.length, runtimePublishedBefore, 'unconfigured runtime moderation must not publish')
      assert.equal(runtimeEvents.some((event) => event.matchKey === fixture.matchKey), false)
      const stored = await pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM chat_messages WHERE match_id=$1', [fixture.matchId],
      )
      assert.equal(stored.rows[0].count, '0', 'rejected or unavailable moderation must not persist a public message')
      const exhausted = await request(testBase, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'rate limit check' }, auth)
      assert.equal(exhausted.status, 429, 'all valid submissions count before moderation')
    })

    await suite.test('approved persistence is idempotent, sequences are room-local and publication happens once after commit', async () => {
      const first = await createFixture()
      const second = await createFixture()
      const auth = token(first.userIds[0])
      const key = randomUUID()
      const input = { idempotencyKey: key, text: '<b>plain text</b>' }
      const accepted = await request(testBase, first.matchKey, '', input, auth)
      assert.equal(accepted.status, 201)
      const acceptedBody = await accepted.json() as { message: { id: string; sequence: string; text: string; createdAt: string; author: { displayName: string } }; duplicate: boolean }
      assert.equal(acceptedBody.duplicate, false)
      assert.equal(acceptedBody.message.text, '<b>plain text</b>')
      assert.equal(acceptedBody.message.author.displayName, 'Chat Fan 0')
      assert.equal(Number.isFinite(Date.parse(acceptedBody.message.createdAt)), true)
      const duplicate = await request(testBase, first.matchKey, '', input, auth)
      assert.equal(duplicate.status, 200)
      const duplicateBody = await duplicate.json() as typeof acceptedBody
      assert.deepEqual(duplicateBody.message, acceptedBody.message)
      assert.equal(duplicateBody.duplicate, true)
      assert.equal((await request(testBase, first.matchKey, '', { idempotencyKey: key, text: 'different text' }, auth)).status, 409)
      assert.equal(events.filter((event) => event.matchKey === first.matchKey).length, 1)
      const otherRoom = await request(testBase, second.matchKey, '', { idempotencyKey: randomUUID(), text: 'next room' }, token(second.userIds[0]))
      assert.equal(otherRoom.status, 201)
      const otherHistory = await request(testBase, second.matchKey)
      assert.deepEqual((await otherHistory.json() as { messages: Array<{ sequence: string }> }).messages.map((message) => message.sequence), ['1'])
      assert.equal((await request(testBase, first.matchKey)).status, 200)
    })

    await suite.test('mocked Gemini adapter passes through authenticated HTTP chat pipeline without external calls', async () => {
      const fixture = await createFixture()
      const moderator = new GeminiChatModerationProvider({
        enabled: true, provider: 'gemini', apiKey: 'integration-test-only', moderationModel: 'mocked-model',
        requestTimeoutMs: 500, maxConcurrentRequests: 2, moderationMaxRequestsPerMinute: 10,
      }, {
        logger: () => undefined,
        fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as { contents: Array<{ parts: Array<{ text: string }> }> }
          const message = (JSON.parse(body.contents[0].parts[0].text) as { message: string }).message
          if (message.includes('unsafe marker')) return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"approved":false,"category":"threat"}' }] } }] }), { status: 200 })
          if (message.includes('provider failure')) return new Response('private provider detail', { status: 503 })
          return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"approved":true,"category":"safe"}' }] } }] }), { status: 200 })
        }) as typeof fetch,
      })
      const geminiBus = new CommittedChatBus()
      const published: string[] = []
      geminiBus.subscribe(({ message }) => { published.push(message.text) })
      const service = createChatService({ pool, moderation: moderator, publisher: geminiBus, moderationTimeoutMs: 500 })
      const aiApp = express()
      aiApp.use(express.json({ limit: '16kb' }))
      aiApp.use('/api/matches', createChatRoutes(service, createChatRateLimitMiddleware(new ChatRateLimitStore())))
      aiApp.use(handleApiError)
      const aiServer = createServer(aiApp)
      await new Promise<void>((resolveListen) => aiServer.listen(0, '127.0.0.1', resolveListen))
      try {
        const aiAddress = aiServer.address()
        assert.ok(aiAddress && typeof aiAddress === 'object')
        const base = `http://127.0.0.1:${aiAddress.port}`
        const auth = token(fixture.userIds[0])
        const approved = await request(base, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'good cricket discussion' }, auth)
        assert.equal(approved.status, 201)
        const rejected = await request(base, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'unsafe marker' }, auth)
        assert.equal(rejected.status, 422)
        const unavailable = await request(base, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'provider failure' }, auth)
        assert.equal(unavailable.status, 503)
        assert.deepEqual(published, ['good cricket discussion'])
        const history = await request(base, fixture.matchKey)
        assert.deepEqual((await history.json() as { messages: Array<{ text: string }> }).messages.map((message) => message.text), ['good cricket discussion'])
      } finally {
        await new Promise<void>((resolveClose) => aiServer.close(() => resolveClose()))
      }
    })

    await suite.test('mocked Decisions API adapter classifies through authenticated HTTP chat pipeline', async () => {
      const fixture = await createFixture()
      const categoryProbabilities = (selected: string, selectedProbability = 0.97) => Object.fromEntries(
        ['safe', 'harassment', 'hate', 'threat', 'sexual', 'spam', 'privacy', 'other_unsafe']
          .map((category) => [category, category === selected ? selectedProbability : (1 - selectedProbability) / 7]),
      )
      const moderator = new GeminiDecisionsChatModerationProvider({
        provider: 'gemini-decisions', requestTimeoutMs: 500, maxConcurrentRequests: 2,
        maxRequestsPerMinute: 10, maxRequestsPerDay: 100, maxInputTokensPerMinute: 40_000,
        model: 'gemini-decision-2', projectId: 'krikbuzz-test-1', location: 'global',
      }, { getAccessToken: async () => 'mock-oauth-token' }, {
        logger: () => undefined,
        fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as { input: string }
          if (body.input.includes('unsafe marker')) {
            return new Response(JSON.stringify({ answers: {
              is_safe: { type: 'noul', noul: 0.005, confidence: 0.995 },
              unsafe_category: { type: 'choice', choice: 'threat', probabilities: categoryProbabilities('threat'), confidence: 0.97 },
            }, usage: { total_input_tokens: 420 } }), { status: 200 })
          }
          if (body.input.includes('provider failure')) return new Response('private provider detail', { status: 500 })
          return new Response(JSON.stringify({ answers: {
            is_safe: { type: 'noul', noul: 0.995, confidence: 0.995 },
            unsafe_category: { type: 'choice', choice: 'safe', probabilities: categoryProbabilities('safe'), confidence: 0.97 },
          }, usage: { total_input_tokens: 390 } }), { status: 200 })
        }) as typeof fetch,
      })
      const decisionsBus = new CommittedChatBus()
      const published: string[] = []
      decisionsBus.subscribe(({ message }) => { published.push(message.text) })
      const service = createChatService({ pool, moderation: moderator, publisher: decisionsBus, moderationTimeoutMs: 500 })
      const decisionsApp = express()
      decisionsApp.use(express.json({ limit: '16kb' }))
      decisionsApp.use('/api/matches', createChatRoutes(service, createChatRateLimitMiddleware(new ChatRateLimitStore())))
      decisionsApp.use(handleApiError)
      const decisionsServer = createServer(decisionsApp)
      await new Promise<void>((resolveListen) => decisionsServer.listen(0, '127.0.0.1', resolveListen))
      try {
        const address = decisionsServer.address()
        assert.ok(address && typeof address === 'object')
        const base = `http://127.0.0.1:${address.port}`
        const auth = token(fixture.userIds[0])
        assert.equal((await request(base, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'good cricket discussion' }, auth)).status, 201)
        assert.equal((await request(base, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'unsafe marker' }, auth)).status, 422)
        assert.equal((await request(base, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'provider failure' }, auth)).status, 503)
        assert.deepEqual(published, ['good cricket discussion'])
        const history = await request(base, fixture.matchKey)
        assert.deepEqual((await history.json() as { messages: Array<{ text: string }> }).messages.map((message) => message.text), ['good cricket discussion'])
      } finally {
        await new Promise<void>((resolveClose) => decisionsServer.close(() => resolveClose()))
      }
    })

    await suite.test('mocked Ollama adapter approves once and never persists or publishes rejected or unavailable messages', async () => {
      const fixture = await createFixture()
      const moderator = new OllamaInferenceProvider({ provider: 'ollama', requestTimeoutMs: 500, maxConcurrentRequests: 1,
        maxRequestsPerMinute: 60, maxRequestsPerDay: 8000, maxInputTokensPerMinute: 40000, ollamaBaseUrl: 'http://127.0.0.1:11434',
        ollamaModel: 'qwen2.5:1.5b', ollamaKeepAlive: '30m', ollamaNumCtx: 2048 }, {
        logger: () => undefined,
        fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as { prompt: string }
          if (body.prompt.includes('unsafe marker')) return new Response(JSON.stringify({ response: 'UNSAFE', done: true }), { status: 200 })
          if (body.prompt.includes('provider failure')) return new Response('private provider detail', { status: 503 })
          return new Response(JSON.stringify({ response: 'SAFE', done: true }), { status: 200 })
        }) as typeof fetch,
      })
      const bus = new CommittedChatBus()
      const published: string[] = []
      bus.subscribe(({ message }) => { published.push(message.text) })
      const service = createChatService({ pool, moderation: moderator, publisher: bus, moderationTimeoutMs: 500 })
      const app = express(); app.use(express.json({ limit: '16kb' })); app.use('/api/matches', createChatRoutes(service, createChatRateLimitMiddleware(new ChatRateLimitStore()))); app.use(handleApiError)
      const server = createServer(app)
      await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
      try {
        const address = server.address(); assert.ok(address && typeof address === 'object')
        const base = `http://127.0.0.1:${address.port}`; const auth = token(fixture.userIds[0])
        assert.equal((await request(base, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'approved message' }, auth)).status, 201)
        assert.equal((await request(base, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'unsafe marker' }, auth)).status, 422)
        assert.equal((await request(base, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'provider failure' }, auth)).status, 503)
        await new Promise<void>((resolveNext) => setImmediate(resolveNext))
        assert.deepEqual(published, ['approved message'])
        const history = await request(base, fixture.matchKey)
        assert.deepEqual((await history.json() as { messages: Array<{ text: string }> }).messages.map((item) => item.text), ['approved message'])
      } finally { await new Promise<void>((resolveClose) => server.close(() => resolveClose())) }
    })

    await suite.test('five valid rejected attempts count before moderation and the sixth receives Retry-After', async () => {
      const fixture = await createFixture()
      const auth = token(fixture.userIds[1])
      for (let index = 0; index < 5; index += 1) {
        const response = await request(testBase, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'reject' }, auth)
        assert.equal(response.status, 422)
      }
      const sixth = await request(testBase, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'reject' }, auth)
      assert.equal(sixth.status, 429)
      assert.ok(Number(sixth.headers.get('retry-after')) >= 1)
    })

    await suite.test('concurrent submissions cannot exceed five and rollback does not publish', async () => {
      const fixture = await createFixture()
      const auth = token(fixture.userIds[2])
      const before = events.length
      const responses = await Promise.all(Array.from({ length: 10 }, () => request(testBase, fixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'concurrent approved' }, auth)))
      assert.equal(responses.filter((response) => response.status === 201).length, 5)
      assert.equal(responses.filter((response) => response.status === 429).length, 5)
      assert.equal(events.length - before, 5)
      const sequenceRows = await pool.query<{ sequences: string[] }>('SELECT array_agg(room_sequence::text ORDER BY room_sequence) AS sequences FROM chat_messages WHERE match_id=$1', [fixture.matchId])
      assert.deepEqual(sequenceRows.rows[0].sequences, ['1', '2', '3', '4', '5'])

      const rollbackFixture = await createFixture()
      await pool.query('UPDATE matches SET last_chat_sequence=9223372036854775807 WHERE id=$1', [rollbackFixture.matchId])
      const rollbackAuth = token(rollbackFixture.userIds[3])
      const rollbackEventCount = events.length
      const rollbackResponse = await request(testBase, rollbackFixture.matchKey, '', { idempotencyKey: randomUUID(), text: 'will not persist' }, rollbackAuth)
      assert.equal(rollbackResponse.status, 500)
      assert.equal(events.length, rollbackEventCount)
      const restored = await pool.query<{ last_chat_sequence: string; messages: string }>(
        'SELECT m.last_chat_sequence::text,(SELECT count(*)::text FROM chat_messages cm WHERE cm.match_id=m.id) AS messages FROM matches m WHERE m.id=$1',
        [rollbackFixture.matchId],
      )
      assert.deepEqual(restored.rows[0], { last_chat_sequence: '9223372036854775807', messages: '0' })
    })
  })
}
