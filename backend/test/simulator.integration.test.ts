import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import test from 'node:test'
import WebSocket from 'ws'
import { assertDedicatedLocalTestUrl } from '../src/utils/test-database-safety'

const testDatabaseUrl = process.env.KRIKBUZZ_DELIVERY_TEST_DATABASE_URL
if (!testDatabaseUrl) {
  test('simulator integration tests require KRIKBUZZ_DELIVERY_TEST_DATABASE_URL', { skip: true }, () => undefined)
} else {
  test('persistent simulator integration suite (dedicated local database only)', async (suite) => {
    const parsed = assertDedicatedLocalTestUrl(testDatabaseUrl)
    assert.equal(parsed.port || '5432', '5433', 'integration database must use local PostgreSQL port 5433')
    const dotenvPath = process.env.DOTENV_CONFIG_PATH
    assert.ok(dotenvPath, 'DOTENV_CONFIG_PATH must point to an empty temporary dotenv file')
    assert.notEqual(resolve(dotenvPath), resolve(__dirname, '..', '.env'), 'backend/.env is forbidden')
    assert.equal(statSync(dotenvPath).size, 0, 'temporary dotenv file must be empty')
    process.env.DATABASE_URL = testDatabaseUrl

    const [{ pool }, engine, repository, wsModule, wsConfig, simulatorModule] = await Promise.all([
      import('../src/config/database'),
      import('../src/services/delivery-ingestion.service'),
      import('../src/repositories/match.repository'),
      import('../src/websocket/live-match-websocket-server'),
      import('../src/websocket/config'),
      import('../src/simulator/simulator.service'),
    ])
    suite.after(async () => pool.end())

    interface Fixture { id: string; key: string; competitionId: string; teams: [string, string] }
    async function fixture(label: string, options: { secondInnings?: boolean; legalBalls?: number; wickets?: number; runs?: number } = {}): Promise<Fixture> {
      const suffix = randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()
      const key = `sim-test-${label}-${suffix.toLowerCase()}`
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const competition = await client.query<{ id: string }>('INSERT INTO competitions(name) VALUES($1) RETURNING id', [`Simulator Test ${suffix}`])
        const teamResults = await Promise.all([
          client.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`R${suffix}`, `Run Team ${suffix}`, 'Run']),
          client.query<{ id: string }>('INSERT INTO teams(code,name,short_name) VALUES($1,$2,$3) RETURNING id', [`S${suffix}`, `Sim Team ${suffix}`, 'Sim']),
        ])
        const teams = [teamResults[0].rows[0].id, teamResults[1].rows[0].id] as [string, string]
        const number = options.secondInnings ? 0 : 1
        const match = await client.query<{ id: string }>(
          `INSERT INTO matches (external_key,competition_id,team_a_id,team_b_id,format,status,data_kind,total_overs,
             active_innings_number,simulator_managed,simulator_match_number)
           VALUES($1,$2,$3,$4,'T20','live','simulated',20,$5,true,$6) RETURNING id`,
          [key, competition.rows[0].id, ...teams, options.secondInnings ? 2 : 1, number],
        )
        if (options.secondInnings) {
          await client.query(`INSERT INTO innings(match_id,innings_number,batting_team_id,bowling_team_id,runs,wickets,
            legal_balls_bowled,target_runs,overs_limit,extras_wides,extras_no_balls,extras_byes,extras_leg_byes,is_complete)
            VALUES($1,1,$2,$3,200,6,120,NULL,20,NULL,NULL,NULL,NULL,true),
                  ($1,2,$3,$2,$4,$5,$6,201,20,6,1,0,3,false)`,
          [match.rows[0].id, teams[0], teams[1], options.runs ?? 156, options.wickets ?? 4, options.legalBalls ?? 104])
        } else {
          await client.query(`INSERT INTO innings(match_id,innings_number,batting_team_id,bowling_team_id,runs,wickets,
            legal_balls_bowled,target_runs,overs_limit,extras_wides,extras_no_balls,extras_byes,extras_leg_byes,is_complete)
            VALUES($1,1,$2,$3,0,0,$4,NULL,20,0,0,0,0,false)`, [match.rows[0].id, teams[0], teams[1], options.legalBalls ?? 0])
        }
        await client.query('UPDATE simulator_control SET current_match_id=$1,next_match_number=$2 WHERE singleton=true', [match.rows[0].id, number + 1])
        await client.query('COMMIT')
        return { id: match.rows[0].id, key, competitionId: competition.rows[0].id, teams }
      } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error }
      finally { client.release() }
    }
    async function cleanup(item: Fixture): Promise<void> {
      await pool.query(`UPDATE simulator_control SET current_match_id=NULL
        WHERE current_match_id=$1 OR current_match_id=(SELECT id FROM matches WHERE external_key='sim-t20-000002')`, [item.id])
      await pool.query("DELETE FROM matches WHERE external_key='sim-t20-000002' AND simulator_managed=true")
      await pool.query('DELETE FROM matches WHERE id=$1', [item.id])
      await pool.query('DELETE FROM players WHERE team_id=ANY($1::uuid[])', [item.teams])
      await pool.query('DELETE FROM teams WHERE id=ANY($1::uuid[])', [item.teams])
      await pool.query('DELETE FROM competitions WHERE id=$1', [item.competitionId])
    }
    async function withFixture(label: string, options: Parameters<typeof fixture>[1], run: (item: Fixture) => Promise<void>): Promise<void> {
      const item = await fixture(label, options)
      try { await run(item) } finally { await cleanup(item) }
    }
    function createSimulator(random: () => number, interval = 2_000) {
      return new simulatorModule.PersistentMatchSimulator({ enabled: true, deliveryIntervalMs: interval,
        inningsBreakMs: 0, matchBreakMs: 0, maxConsecutiveIllegal: 4 }, random)
    }

    await suite.test('disabled configuration rejects admin start and step without database work', async () => {
      const disabled = new simulatorModule.PersistentMatchSimulator({
        enabled: false, deliveryIntervalMs: 2_000, inningsBreakMs: 3_000, matchBreakMs: 5_000, maxConsecutiveIllegal: 4,
      })
      await assert.rejects(disabled.control('start'), /disabled by server configuration/)
      await assert.rejects(disabled.control('step'), /disabled by server configuration/)
      assert.equal(await disabled.runOnce(), false)
      await disabled.start()
      assert.equal(disabled.status, 'disabled')
    })

    await suite.test('resumes an aggregate-only chase without fabricating history; persists a player, delivery and score snapshot; broadcasts to WS', async () => {
      await withFixture('demo-baseline', { secondInnings: true }, async (item) => {
        const server = createServer()
        const gateway = new wsModule.LiveMatchWebSocketServer(server, {
          getReplayBoundary: repository.getReplayBoundary,
          getBallsThrough: repository.getBallsThrough,
          getBalls: repository.getBalls,
        }, wsConfig.loadWebSocketConfig({ WS_RECONCILE_INTERVAL_MS: '0' }))
        await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
        const address = server.address(); assert.ok(address && typeof address === 'object')
        const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws?matchId=${item.key}&since=0`)
        const messages: Array<Record<string, unknown>> = []
        let resolveBall!: () => void
        let ballTimeout: NodeJS.Timeout
        const ballArrived = new Promise<void>((resolveBallEvent, rejectBall) => {
          resolveBall = () => { clearTimeout(ballTimeout); resolveBallEvent() }
          ballTimeout = setTimeout(() => rejectBall(new Error('Timed out waiting for simulated WebSocket ball')), 3_000)
        })
        socket.on('message', (data) => {
          const message = JSON.parse(data.toString()) as Record<string, unknown>
          messages.push(message)
          if (message.type === 'ball') resolveBall()
        })
        try {
          await new Promise<void>((resolveOpen, reject) => { socket.once('open', resolveOpen); socket.once('error', reject) })
          const simulator = createSimulator(() => 0)
          await simulator.runOnce()
          await ballArrived
          const persisted = await pool.query<{ sequence_no: string; idempotency_key: string; batter_id: string; bowler_id: string;
            batter_runs: number; extra_runs: number; extra_type: string | null; is_legal_delivery: boolean; wicket_type: string | null;
            dismissed_player_id: string | null; occurred_at: Date; innings_runs_after: number; legal_balls_after: number }>(
            `SELECT d.sequence_no,d.idempotency_key,d.batter_id,d.bowler_id,d.batter_runs,d.extra_runs,d.extra_type,
                    d.is_legal_delivery,d.wicket_type,d.dismissed_player_id,d.occurred_at,d.innings_runs_after,d.legal_balls_after
               FROM deliveries d WHERE d.match_id=$1`, [item.id],
          )
          assert.equal(persisted.rows.length, 1)
          assert.equal(Number(persisted.rows[0].sequence_no), 1)
          assert.ok(persisted.rows[0].batter_id)
          assert.equal(persisted.rows[0].innings_runs_after, 156)
          assert.equal(persisted.rows[0].legal_balls_after, 105)
          assert.equal(messages.filter((m) => m.type === 'ball').length, 1)
          const scorecard = await repository.getScorecard(item.key)
          assert.equal(scorecard.innings[1].runs, 156)
          const replay = await repository.getBalls(item.key, 0, 10)
          assert.deepEqual(replay.balls.map((row) => row.sequence), [1])
          const state = await pool.query<{ reduced_fidelity: boolean }>('SELECT reduced_fidelity FROM simulator_innings_state WHERE match_id=$1 AND innings_number=2', [item.id])
          assert.equal(state.rows[0].reduced_fidelity, true)
          const playerState = await pool.query<{ state_after: Record<string, unknown> }>(
            'SELECT to_jsonb(s) AS state_after FROM simulator_innings_state s WHERE match_id=$1 AND innings_number=2', [item.id],
          )
          const original = persisted.rows[0]
          const originalPayload = {
            matchKey: item.key, inningsNumber: 2, idempotencyKey: original.idempotency_key,
            batterRuns: original.batter_runs, extraRuns: original.extra_runs, extraType: original.extra_type,
            isLegalDelivery: original.is_legal_delivery, batterId: original.batter_id, bowlerId: original.bowler_id,
            wicketType: original.wicket_type, dismissedPlayerId: original.dismissed_player_id,
            occurredAt: original.occurred_at.toISOString(),
          }
          await pool.query(`INSERT INTO simulator_pending_deliveries(match_id,innings_number,idempotency_key,payload,state_after)
            VALUES($1,2,$2,$3::jsonb,$4::jsonb)`, [item.id, original.idempotency_key, JSON.stringify(originalPayload), JSON.stringify(playerState.rows[0].state_after)])
          await createSimulator(() => 0.99).runOnce()
          const afterRetry = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM deliveries WHERE match_id=$1', [item.id])
          assert.equal(afterRetry.rows[0].count, 1)
          assert.equal(messages.filter((m) => m.type === 'ball').length, 1)
          await createSimulator(() => 0.3).runOnce()
          const resumed = await pool.query<{ count: number; runs: number }>('SELECT count(*)::int AS count,(SELECT runs FROM innings WHERE match_id=$1 AND innings_number=2) AS runs FROM deliveries WHERE match_id=$1', [item.id])
          assert.equal(resumed.rows[0].count, 2)
          assert.equal(resumed.rows[0].runs, 157)
        } finally {
          socket.terminate(); await gateway.close()
          if (server.listening) await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
        }
      })
    })

    await suite.test('completes both innings through ingestion and transactionally creates one preserved successor', async () => {
      await withFixture('rotation', { legalBalls: 119 }, async (item) => {
        const simulator = createSimulator(() => 0)
        await simulator.runOnce()
        let first = await pool.query<{ legal_balls_bowled: number; is_complete: boolean }>('SELECT legal_balls_bowled,is_complete FROM innings WHERE match_id=$1 AND innings_number=1', [item.id])
        assert.deepEqual([first.rows[0].legal_balls_bowled, first.rows[0].is_complete], [120, true])
        await simulator.runOnce()
        const chase = await pool.query<{ active_innings_number: number; target_runs: number; runs: number }>(
          'SELECT m.active_innings_number,i.target_runs,i.runs FROM matches m JOIN innings i ON i.match_id=m.id AND i.innings_number=2 WHERE m.id=$1', [item.id],
        )
        assert.deepEqual([chase.rows[0].active_innings_number, chase.rows[0].target_runs, chase.rows[0].runs], [2, 1, 0])
        const wicketSimulator = createSimulator(() => 0.92)
        for (let wicket = 0; wicket < 10; wicket += 1) await wicketSimulator.runOnce()
        const completed = await pool.query<{ status: string; wickets: number; result_text: string }>(
          'SELECT m.status,i.wickets,m.result_text FROM matches m JOIN innings i ON i.match_id=m.id AND i.innings_number=2 WHERE m.id=$1', [item.id],
        )
        assert.equal(completed.rows[0].status, 'completed')
        assert.equal(completed.rows[0].wickets, 10)
        assert.ok(completed.rows[0].result_text)
        await simulator.runOnce()
        const successor = await pool.query<{ external_key: string; simulator_managed: boolean; status: string }>(
          'SELECT external_key,simulator_managed,status FROM matches WHERE simulator_managed=true AND simulator_match_number=2',
        )
        assert.equal(successor.rows.length, 1)
        assert.equal(successor.rows[0].simulator_managed, true)
        assert.equal(successor.rows[0].status, 'live')
        const history = await pool.query<{ status: string; sequence: string }>('SELECT status,last_delivery_sequence::text AS sequence FROM matches WHERE id=$1', [item.id])
        assert.equal(history.rows[0].status, 'completed')
        assert.equal(Number(history.rows[0].sequence), 11)
        assert.ok(successor.rows[0].external_key.startsWith('sim-t20-'))
      })
    })

    await suite.test('uses a database-wide advisory owner lock and cleanly stops the loop', async () => {
      await withFixture('owner', {}, async (item) => {
        const first = createSimulator(() => 0, 500)
        const second = createSimulator(() => 0, 500)
        const sequence = async () => Number((await pool.query<{ last_delivery_sequence: string }>(
          'SELECT last_delivery_sequence::text FROM matches WHERE id=$1', [item.id],
        )).rows[0].last_delivery_sequence)
        const waitForSequence = async (target: number) => {
          const deadline = Date.now() + 3_000
          while (Date.now() < deadline) {
            if (await sequence() >= target) return
            await new Promise<void>((resolveTick) => setTimeout(resolveTick, 20))
          }
          assert.fail(`simulator did not reach sequence ${target}`)
        }
        try {
          await first.start()
          for (let attempt = 0; first.status !== 'running' && attempt < 100; attempt += 1) {
            await new Promise<void>((resolveTick) => setTimeout(resolveTick, 10))
          }
          assert.equal(first.status, 'running')
          await second.start()
          for (let attempt = 0; second.status !== 'waiting_for_owner' && attempt < 100; attempt += 1) {
            await new Promise<void>((resolveTick) => setTimeout(resolveTick, 10))
          }
          assert.equal(second.status, 'waiting_for_owner')
          await waitForSequence(2)
          const cadence = await pool.query<{ occurred_at: Date }>(
            'SELECT occurred_at FROM deliveries WHERE match_id=$1 ORDER BY sequence_no', [item.id],
          )
          const gap = cadence.rows[1].occurred_at.getTime() - cadence.rows[0].occurred_at.getTime()
          assert.ok(gap >= 400 && gap < 3_000, `observed delivery interval ${gap}ms`)
          await second.stop()

          await first.control('stop')
          assert.equal(first.status, 'stopped')
          const stoppedSequence = await sequence()
          await new Promise<void>((resolveTick) => setTimeout(resolveTick, 600))
          assert.equal(await sequence(), stoppedSequence)

          await first.control('step')
          assert.equal(await sequence(), stoppedSequence + 1)
          assert.equal(first.status, 'stopped')
          await first.control('step')
          assert.equal(await sequence(), stoppedSequence + 2)
          await first.control('stop')
          assert.equal(first.status, 'stopped')

          await first.control('start')
          assert.equal(first.status, 'running')
          await first.control('start')
          await waitForSequence(stoppedSequence + 3)
          await first.control('stop')
          assert.equal(first.status, 'stopped')

          const concurrent = await Promise.all([
            first.control('start'), first.control('stop'), first.control('step'),
          ])
          assert.ok(concurrent.length === 3)
          assert.equal(first.status, 'stopped')
          const beforeBlockedStop = await sequence()
          const blocker = await pool.connect()
          let stopPromise: Promise<unknown> | null = null
          let queuedStep: Promise<unknown> | null = null
          let stopResolved = false
          try {
            await blocker.query('BEGIN')
            await blocker.query('SELECT id FROM matches WHERE id=$1 FOR NO KEY UPDATE', [item.id])
            const blockerPidResult = await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
            const blockerPid = blockerPidResult.rows[0].pid
            await first.control('start')
            const lockDeadline = Date.now() + 3_000
            let blockedSessions: Array<{ pid: number; wait_event_type: string | null; wait_event: string | null; query: string }> = []
            while (Date.now() < lockDeadline) {
              const waiting = await pool.query<{ pid: number; wait_event_type: string | null; wait_event: string | null; query: string }>(
                `SELECT pid,wait_event_type,wait_event,left(query,400) AS query
                   FROM pg_stat_activity
                  WHERE pid<>pg_backend_pid() AND $1=ANY(pg_blocking_pids(pid))`, [blockerPid],
              )
              blockedSessions = waiting.rows
              if (blockedSessions.some((session) => session.wait_event_type === 'Lock' && /FOR UPDATE OF m/i.test(session.query))) break
              await new Promise<void>((resolveTick) => setTimeout(resolveTick, 20))
            }
            const ingestionBlocked = blockedSessions.some((session) => session.wait_event_type === 'Lock' && /FOR UPDATE OF m/i.test(session.query))
            assert.equal(ingestionBlocked, true,
              `delivery ingestion should wait on the controlled match-row lock; observed=${JSON.stringify({
                simulatorStatus: first.status, sequence: await sequence(), blockedSessions,
              })}`)
            stopPromise = first.control('stop').then(() => { stopResolved = true })
            queuedStep = first.control('step')
            await new Promise<void>((resolveTick) => setImmediate(resolveTick))
            assert.equal(first.status, 'stopping')
            assert.equal(stopResolved, false, 'stop must wait while the scheduled delivery is blocked in ingestion')
            await blocker.query('COMMIT')
            await stopPromise
            await queuedStep
          } finally {
            await blocker.query('ROLLBACK').catch(() => undefined)
            blocker.release()
          }
          assert.equal(first.status, 'stopped')
          assert.equal(await sequence(), beforeBlockedStop + 2)
          const beforeShutdown = await sequence()
          await first.shutdown()
          assert.equal(first.status, 'shutdown')
          await assert.rejects(first.control('start'), /shut down/)
          await assert.rejects(first.control('step'), /shut down/)
          assert.equal(await sequence(), beforeShutdown)
        } finally { await first.shutdown(); await second.stop() }
        assert.equal(first.status, 'shutdown')
      })
    })
  })
}
