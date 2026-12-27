import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import test from 'node:test'
import WebSocket from 'ws'
import { assertDedicatedLocalTestUrl } from '../src/utils/test-database-safety'

const testDatabaseUrl = process.env.KRIKBUZZ_DELIVERY_TEST_DATABASE_URL

if (!testDatabaseUrl) {
  test('WebSocket integration tests require KRIKBUZZ_DELIVERY_TEST_DATABASE_URL', { skip: true }, () => undefined)
} else {
  test('database-backed WebSocket replay and live delivery suite (dedicated local database only)', async (suite) => {
    const parsed = assertDedicatedLocalTestUrl(testDatabaseUrl)
    assert.equal(parsed.port || '5432', '5433', 'integration database must use local PostgreSQL port 5433')
    const dotenvPath = process.env.DOTENV_CONFIG_PATH
    assert.ok(dotenvPath, 'DOTENV_CONFIG_PATH must point to an empty temporary dotenv file')
    assert.notEqual(resolve(dotenvPath), resolve(__dirname, '..', '.env'), 'backend/.env is forbidden')
    assert.equal(statSync(dotenvPath).size, 0, 'temporary dotenv file must be empty')

    process.env.DATABASE_URL = testDatabaseUrl
    const [{ pool }, engine, repository, realtime, gatewayModule, configModule] = await Promise.all([
      import('../src/config/database'),
      import('../src/services/delivery-ingestion.service'),
      import('../src/repositories/match.repository'),
      import('../src/realtime/committed-delivery-bus'),
      import('../src/websocket/live-match-websocket-server'),
      import('../src/websocket/config'),
    ])
    suite.after(async () => pool.end())

    interface Fixture { matchId: string; key: string; competitionId: string; teams: [string, string] }
    async function createFixture(label: string): Promise<Fixture> {
      const suffix = randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()
      const key = `ws-test-${label}-${suffix.toLowerCase()}`
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const competition = await client.query<{ id: string }>('INSERT INTO competitions (name) VALUES ($1) RETURNING id', [`WS Test ${suffix}`])
        const teams = await Promise.all([
          client.query<{ id: string }>('INSERT INTO teams (code,name,short_name) VALUES ($1,$2,$3) RETURNING id', [`W${suffix}`, `WS Bat ${suffix}`, 'Bat']),
          client.query<{ id: string }>('INSERT INTO teams (code,name,short_name) VALUES ($1,$2,$3) RETURNING id', [`Z${suffix}`, `WS Bowl ${suffix}`, 'Bowl']),
        ])
        const teamIds = [teams[0].rows[0].id, teams[1].rows[0].id] as [string, string]
        const match = await client.query<{ id: string }>(
          `INSERT INTO matches (external_key,competition_id,team_a_id,team_b_id,format,status,data_kind,total_overs)
           VALUES ($1,$2,$3,$4,'T20','live','simulated',3) RETURNING id`,
          [key, competition.rows[0].id, ...teamIds],
        )
        await client.query(
          `INSERT INTO innings (match_id,innings_number,batting_team_id,bowling_team_id,runs,wickets,legal_balls_bowled,
             overs_limit,extras_wides,extras_no_balls,extras_byes,extras_leg_byes,is_complete)
           VALUES ($1,1,$2,$3,0,0,0,3,0,0,0,0,false)`,
          [match.rows[0].id, ...teamIds],
        )
        await client.query('UPDATE matches SET active_innings_number=1 WHERE id=$1', [match.rows[0].id])
        await client.query('COMMIT')
        return { matchId: match.rows[0].id, key, competitionId: competition.rows[0].id, teams: teamIds }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      } finally { client.release() }
    }
    async function dispose(fixture: Fixture): Promise<void> {
      await pool.query('DELETE FROM matches WHERE id=$1', [fixture.matchId])
      await pool.query('DELETE FROM teams WHERE id=ANY($1::uuid[])', [fixture.teams])
      await pool.query('DELETE FROM competitions WHERE id=$1', [fixture.competitionId])
    }
    async function withFixture<T>(label: string, work: (fixture: Fixture) => Promise<T>): Promise<T> {
      const fixture = await createFixture(label)
      try { return await work(fixture) } finally { await dispose(fixture) }
    }
    function event(key: string, idempotencyKey = randomUUID()) {
      return { matchKey: key, inningsNumber: 1, idempotencyKey, batterRuns: 1, extraRuns: 0, extraType: null,
        isLegalDelivery: true, occurredAt: '2026-12-27T12:00:00.000Z' }
    }
    function connect(port: number, key: string, since = 0): WebSocket {
      return new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${encodeURIComponent(key)}&since=${since}`)
    }
    function messages(socket: WebSocket): { items: Array<Record<string, unknown>>; waitFor: (predicate: (message: Record<string, unknown>) => boolean) => Promise<Record<string, unknown>> } {
      const items: Array<Record<string, unknown>> = []
      const waiters: Array<{ predicate: (message: Record<string, unknown>) => boolean; resolve: (message: Record<string, unknown>) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }> = []
      socket.on('message', (data) => {
        const message = JSON.parse(data.toString()) as Record<string, unknown>
        items.push(message)
        for (const waiter of [...waiters]) if (waiter.predicate(message)) {
          clearTimeout(waiter.timer); waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message)
        }
      })
      return { items, waitFor: (predicate) => {
        const found = items.find(predicate)
        if (found) return Promise.resolve(found)
        return new Promise((resolveWait, reject) => {
          const waiter = { predicate, resolve: resolveWait, reject, timer: setTimeout(() => {
            waiters.splice(waiters.indexOf(waiter), 1); reject(new Error('Timed out waiting for WebSocket message'))
          }, 3_000) }
          waiters.push(waiter)
        })
      } }
    }
    async function open(socket: WebSocket): Promise<void> {
      await new Promise<void>((resolveOpen, reject) => { socket.once('open', resolveOpen); socket.once('error', reject) })
    }
    async function listen(source: typeof repository, options: { replayPageSize?: number; reconcileIntervalMs?: number } = {}): Promise<{ server: Server; gateway: InstanceType<typeof gatewayModule.LiveMatchWebSocketServer>; port: number }> {
      const server = createServer()
      const config = configModule.loadWebSocketConfig({ WS_REPLAY_PAGE_SIZE: String(options.replayPageSize ?? 2), WS_RECONCILE_INTERVAL_MS: String(options.reconcileIntervalMs ?? 0) })
      const gateway = new gatewayModule.LiveMatchWebSocketServer(server, {
        getReplayBoundary: source.getReplayBoundary,
        getBallsThrough: source.getBallsThrough,
        getBalls: source.getBalls,
      }, config, realtime.committedDeliveryBus)
      await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
      const address = server.address()
      assert.ok(address && typeof address === 'object')
      return { server, gateway, port: address.port }
    }
    async function stop(context: { server: Server; gateway: InstanceType<typeof gatewayModule.LiveMatchWebSocketServer> }, sockets: WebSocket[]): Promise<void> {
      for (const socket of sockets) if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.terminate()
      await context.gateway.close()
      if (context.server.listening) await new Promise<void>((resolveClose) => context.server.close(() => resolveClose()))
    }

    await suite.test('subscribes, streams in order to two clients, isolates rooms, suppresses retry, replays snapshots and paginates', async () => {
      await withFixture('primary', async (fixture) => withFixture('other', async (other) => {
        const historical = [
          await engine.ingestDelivery(event(fixture.key)),
          await engine.ingestDelivery(event(fixture.key)),
          await engine.ingestDelivery(event(fixture.key)),
        ]
        const context = await listen(repository, { replayPageSize: 2 })
        const sockets: WebSocket[] = []
        try {
          const a = connect(context.port, fixture.key); const b = connect(context.port, fixture.key); const isolated = connect(context.port, other.key)
          sockets.push(a, b, isolated)
          const ma = messages(a); const mb = messages(b); const mo = messages(isolated)
          await Promise.all([open(a), open(b), open(isolated)])
          await Promise.all([ma.waitFor((m) => m.type === 'replay_complete'), mb.waitFor((m) => m.type === 'replay_complete'), mo.waitFor((m) => m.type === 'replay_complete')])
          assert.equal((ma.items.find((m) => m.type === 'replay_complete')?.throughSequence), 3)
          assert.deepEqual(ma.items.filter((m) => m.type === 'ball').map((m) => m.seq), [1, 2, 3])
          const historicalSnapshot = ma.items.find((m) => m.type === 'ball' && m.seq === 1)?.score as { runs: number }
          assert.equal(historicalSnapshot.runs, historical[0].delivery.scoreAfterDelivery?.runs)
          assert.notEqual(historicalSnapshot.runs, historical[2].delivery.scoreAfterDelivery?.runs)
          const latencyStart = performance.now()
          const firstEvent = event(fixture.key)
          const first = await engine.ingestDelivery(firstEvent)
          await Promise.all([ma.waitFor((m) => m.type === 'ball' && m.seq === 4), mb.waitFor((m) => m.type === 'ball' && m.seq === 4)])
          const latencyMs = performance.now() - latencyStart
          assert.ok(latencyMs < 3_000, `local delivery took ${latencyMs.toFixed(1)}ms`)
          assert.equal(mo.items.some((m) => m.type === 'ball'), false)
          assert.equal((await engine.ingestDelivery(firstEvent)).duplicate, true)
          await new Promise<void>((resolveTick) => setImmediate(resolveTick))
          assert.equal(ma.items.filter((m) => m.type === 'ball').length, 4)
          assert.deepEqual(ma.items.filter((m) => m.type === 'ball').map((m) => m.seq), [1, 2, 3, 4])
          assert.deepEqual(mb.items.filter((m) => m.type === 'ball').map((m) => m.seq), [1, 2, 3, 4])
          assert.equal(first.delivery.sequence, 4)
          assert.ok(latencyMs >= 0)
          console.info(`WebSocket local commit-to-client latency: ${latencyMs.toFixed(1)}ms`)
        } finally { await stop(context, sockets) }
      }))
    })

    await suite.test('rejects unknown matches and future cursors, then disconnects and reconnects from a cursor', async () => {
      await withFixture('reconnect', async (fixture) => {
        const context = await listen(repository)
        const sockets: WebSocket[] = []
        try {
          const unknown = connect(context.port, `missing-${randomUUID()}`); sockets.push(unknown)
          const unknownStatus = await new Promise<number>((resolveStatus, reject) => { unknown.once('unexpected-response', (_request, response) => resolveStatus(response.statusCode ?? 0)); unknown.once('error', reject) })
          assert.equal(unknownStatus, 404)
          await engine.ingestDelivery(event(fixture.key))
          const future = connect(context.port, fixture.key, 2); sockets.push(future)
          const futureStatus = await new Promise<number>((resolveStatus, reject) => { future.once('unexpected-response', (_request, response) => resolveStatus(response.statusCode ?? 0)); future.once('error', reject) })
          assert.equal(futureStatus, 409)
          const first = connect(context.port, fixture.key, 0); sockets.push(first)
          const firstMessages = messages(first); await open(first)
          await firstMessages.waitFor((m) => m.type === 'replay_complete')
          assert.deepEqual(firstMessages.items.filter((m) => m.type === 'ball').map((m) => m.seq), [1])
          first.terminate()
          const resumed = connect(context.port, fixture.key, 1); sockets.push(resumed)
          const resumedMessages = messages(resumed); await open(resumed)
          await resumedMessages.waitFor((m) => m.type === 'replay_complete')
          const second = await engine.ingestDelivery(event(fixture.key))
          await resumedMessages.waitFor((m) => m.type === 'ball' && m.seq === 2)
          assert.equal(second.delivery.sequence, 2)
          assert.deepEqual(resumedMessages.items.filter((m) => m.type === 'ball').map((m) => m.seq), [2])
        } finally { await stop(context, sockets) }
      })
    })

    await suite.test('replay-to-live barrier, concurrent commits and missed-notification reconciliation recover in sequence', async () => {
      await withFixture('barrier', async (fixture) => {
        let entered!: () => void
        let release!: () => void
        const enteredPage = new Promise<void>((resolveEntered) => { entered = resolveEntered })
        const barrier = new Promise<void>((resolveRelease) => { release = resolveRelease })
        let blocked = false
        const source = {
          ...repository,
          getBallsThrough: async (key: string, since: number, limit: number, through: number) => {
            if (!blocked) { blocked = true; entered(); await barrier }
            return repository.getBallsThrough(key, since, limit, through)
          },
        }
        const context = await listen(source as typeof repository, { replayPageSize: 1 })
        const sockets: WebSocket[] = []
        try {
          await engine.ingestDelivery(event(fixture.key))
          const socket = connect(context.port, fixture.key); sockets.push(socket)
          const received = messages(socket); await open(socket)
          await enteredPage
          const commits = await Promise.all([engine.ingestDelivery(event(fixture.key)), engine.ingestDelivery(event(fixture.key))])
          release()
          await received.waitFor((m) => m.type === 'ball' && m.seq === 3)
          assert.deepEqual(received.items.filter((m) => m.type === 'ball').map((m) => m.seq), [1, 2, 3])
          assert.deepEqual(commits.map((item) => item.delivery.sequence).sort((x, y) => x - y), [2, 3])
        } finally { release(); await stop(context, sockets) }
      })
      await withFixture('reconcile', async (fixture) => {
        const silentBus = new realtime.CommittedDeliveryBus()
        const server = createServer()
        const gateway = new gatewayModule.LiveMatchWebSocketServer(server, {
          getReplayBoundary: repository.getReplayBoundary,
          getBallsThrough: repository.getBallsThrough,
          getBalls: repository.getBalls,
        }, configModule.loadWebSocketConfig({ WS_RECONCILE_INTERVAL_MS: '50' }), silentBus)
        await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
        const address = server.address(); assert.ok(address && typeof address === 'object')
        const socket = connect(address.port, fixture.key)
        try {
          const received = messages(socket); await open(socket)
          await received.waitFor((m) => m.type === 'replay_complete')
          await engine.ingestDelivery(event(fixture.key))
          await received.waitFor((m) => m.type === 'ball' && m.seq === 1)
          assert.deepEqual(received.items.filter((m) => m.type === 'ball').map((m) => m.seq), [1])
        } finally { await stop({ server, gateway }, [socket]) }
      })
    })

    await suite.test('rollback sends no event and ordered dispatcher handles out-of-order notifications from persisted rows', async () => {
      await withFixture('rollback', async (fixture) => {
        const context = await listen(repository)
        const sockets: WebSocket[] = []
        try {
          const socket = connect(context.port, fixture.key); sockets.push(socket)
          const received = messages(socket); await open(socket)
          await received.waitFor((m) => m.type === 'replay_complete')
          const client = await pool.connect()
          try {
            await client.query('BEGIN')
            await client.query('UPDATE matches SET last_delivery_sequence=1 WHERE external_key=$1', [fixture.key])
            await client.query(
              `INSERT INTO deliveries (match_id,innings_id,sequence_no,idempotency_key,over_number,delivery_in_over,
                 batter_runs,extra_runs,is_legal_delivery,occurred_at,innings_runs_after,innings_wickets_after,legal_balls_after,
                 extras_wides_after,extras_no_balls_after,extras_byes_after,extras_leg_byes_after)
               SELECT m.id,i.id,1,$2,1,1,1,0,true,now(),1,0,1,0,0,0,0
                 FROM matches m JOIN innings i ON i.match_id=m.id AND i.innings_number=1 WHERE m.external_key=$1`,
              [fixture.key, randomUUID()],
            )
            await client.query('ROLLBACK')
          } finally { client.release() }
          assert.equal(received.items.some((m) => m.type === 'ball'), false)
          const committed = await pool.connect()
          try {
            await committed.query('BEGIN')
            await committed.query('UPDATE matches SET last_delivery_sequence=2 WHERE external_key=$1', [fixture.key])
            await committed.query(
              `INSERT INTO deliveries (match_id,innings_id,sequence_no,idempotency_key,over_number,delivery_in_over,
                 batter_runs,extra_runs,is_legal_delivery,occurred_at,innings_runs_after,innings_wickets_after,legal_balls_after,
                 extras_wides_after,extras_no_balls_after,extras_byes_after,extras_leg_byes_after)
               SELECT m.id,i.id,g.seq,gen_random_uuid(),1,g.seq,1,0,true,now(),g.seq,0,g.seq,0,0,0,0
                 FROM matches m JOIN innings i ON i.match_id=m.id AND i.innings_number=1 CROSS JOIN generate_series(1,2) AS g(seq)
                WHERE m.external_key=$1 ORDER BY g.seq`,
              [fixture.key],
            )
            await committed.query('COMMIT')
          } catch (error) {
            await committed.query('ROLLBACK').catch(() => undefined)
            throw error
          } finally { committed.release() }
          realtime.committedDeliveryBus.publish({ matchId: fixture.key, sequence: 2 })
          realtime.committedDeliveryBus.publish({ matchId: fixture.key, sequence: 1 })
          await received.waitFor((m) => m.type === 'ball' && m.seq === 2)
          assert.deepEqual(received.items.filter((m) => m.type === 'ball').map((m) => m.seq), [1, 2])
          await context.gateway.close()
          assert.equal(context.gateway.activeSubscriptionCount, 0)
          assert.equal(context.gateway.activeRoomCount, 0)
        } finally { await stop(context, sockets) }
      })
    })
  })
}
