import { randomUUID } from 'node:crypto'
import type { PoolClient, QueryResultRow } from 'pg'
import { pool } from '../config/database'
import { activateChaseInnings, ingestDelivery } from '../services/delivery-ingestion.service'
import { loadSimulatorConfig, type SimulatorConfig } from './config'
import { NonOverlappingTick } from './non-overlapping-tick'
import { SerialOperationQueue } from './serial-operation-queue'
import { makeSimulatedDelivery } from './outcomes'
import { advanceSimulatorPlayerState } from './player-state'

const ADVISORY_LOCK_A = 73_841
const ADVISORY_LOCK_B = 3_801
const MAX_RETRY_MS = 10_000

export type SimulatorStatus = 'disabled' | 'starting' | 'running' | 'waiting_for_owner' | 'recovering' | 'stopping' | 'stopped' | 'shutdown'
export type SimulatorAction = 'start' | 'stop' | 'step'

export class SimulatorControlError extends Error {
  constructor(public readonly statusCode: 409 | 503, message: string) { super(message); this.name = 'SimulatorControlError' }
}

interface InningsRow extends QueryResultRow {
  innings_number: number
  batting_team_id: string
  bowling_team_id: string
  runs: number
  wickets: number
  legal_balls_bowled: number
  target_runs: number | null
  is_complete: boolean
}
interface MatchRow extends QueryResultRow {
  id: string
  external_key: string
  status: string
  format: string
  active_innings_number: number | null
  team_a_id: string
  team_b_id: string
  team_a_code: string
  team_b_code: string
}
interface SimInningsState extends QueryResultRow {
  striker_id: string
  non_striker_id: string
  current_bowler_id: string
  next_batter_number: number
  next_bowler_number: number
  dismissed_player_ids: string[]
  reduced_fidelity: boolean
  consecutive_illegal: number
}
interface PendingDelivery extends QueryResultRow {
  match_id: string
  innings_number: number
  idempotency_key: string
  payload: Record<string, unknown>
  state_after: SimInningsState
}

const delay = (milliseconds: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve()
  const finish = () => { signal.removeEventListener('abort', onAbort); resolve() }
  const timer = setTimeout(finish, milliseconds)
  const onAbort = () => { clearTimeout(timer); finish() }
  signal.addEventListener('abort', onAbort, { once: true })
})

function safeErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') return error.code
  return error instanceof Error ? error.name : 'UnknownError'
}

export class PersistentMatchSimulator {
  private statusValue: SimulatorStatus = 'stopped'
  private started = false
  private stopping = false
  private permanentlyShutdown = false
  private loop: Promise<void> | null = null
  private abortController: AbortController | null = null
  private lockClient: PoolClient | null = null
  private readonly tickGate = new NonOverlappingTick()
  private readonly lifecycleQueue = new SerialOperationQueue()
  private transition: { key: string; at: number } | null = null
  private startDecision: Promise<void> | null = null
  private resolveStartDecision: (() => void) | null = null

  constructor(
    private readonly config: SimulatorConfig = loadSimulatorConfig(),
    private readonly random: () => number = Math.random,
    private readonly now: () => number = Date.now,
  ) {}

  get status(): SimulatorStatus { return this.statusValue }

  async start(): Promise<void> {
    await this.lifecycleQueue.run(() => this.startInternal())
  }

  private async startInternal(): Promise<void> {
    if (this.permanentlyShutdown) throw new SimulatorControlError(409, 'Simulator is shut down')
    if (!this.config.enabled) { this.statusValue = 'disabled'; return }
    if (this.started) return
    this.started = true
    this.stopping = false
    this.statusValue = 'starting'
    this.abortController = new AbortController()
    this.startDecision = new Promise<void>((resolve) => { this.resolveStartDecision = resolve })
    this.loop = this.runLoop(this.abortController.signal)
  }

  async stop(): Promise<void> {
    await this.lifecycleQueue.run(() => this.stopInternal(false))
  }

  async shutdown(): Promise<void> {
    await this.lifecycleQueue.run(() => this.stopInternal(true))
  }

  private async stopInternal(permanent: boolean): Promise<void> {
    if (this.permanentlyShutdown) { this.statusValue = 'shutdown'; return }
    if (!this.started) {
      this.stopping = false
      this.permanentlyShutdown = permanent
      this.statusValue = permanent ? 'shutdown' : (this.config.enabled ? 'stopped' : 'disabled')
      return
    }
    this.statusValue = 'stopping'
    this.stopping = true
    if (permanent) this.permanentlyShutdown = true
    this.resolveStartDecision?.(); this.resolveStartDecision = null
    this.abortController?.abort()
    try {
      await this.loop
    } finally {
      await this.releaseOwnership()
      this.started = false
      this.stopping = false
      this.statusValue = permanent ? 'shutdown' : 'stopped'
    }
    console.info(permanent ? 'Simulator permanently shut down' : 'Simulator stopped')
  }

  private async releaseOwnership(): Promise<void> {
    if (!this.lockClient) return
    await this.lockClient.query('SELECT pg_advisory_unlock($1,$2)', [ADVISORY_LOCK_A, ADVISORY_LOCK_B]).catch(() => undefined)
    this.lockClient.release()
    this.lockClient = null
  }

  /** One serialized simulator decision/tick; useful for controlled integration tests. */
  async runOnce(): Promise<boolean> {
    if (!this.config.enabled || this.stopping || this.permanentlyShutdown) return false
    return this.tickGate.run(() => this.tick())
  }

  async control(action: SimulatorAction): Promise<SimulatorStatus> {
    return this.lifecycleQueue.run(() => this.controlInternal(action))
  }

  private async controlInternal(action: SimulatorAction): Promise<SimulatorStatus> {
    if (this.permanentlyShutdown) throw new SimulatorControlError(409, 'Simulator is shut down')
    if (!this.config.enabled) throw new SimulatorControlError(409, 'Simulator is disabled by server configuration')
    if (action === 'start') {
      if (this.stopping) throw new SimulatorControlError(409, 'Simulator is stopping')
      await this.startInternal()
      if (this.statusValue === 'starting' && this.startDecision) await this.startDecision
      if (this.statusValue === 'waiting_for_owner') throw new SimulatorControlError(409, 'Another simulator worker owns the database lock')
      if (this.statusValue === 'recovering') throw new SimulatorControlError(503, 'Simulator could not acquire its database state')
      if (this.statusValue === 'stopping' || this.statusValue === 'stopped') throw new SimulatorControlError(409, 'Simulator did not remain started')
      return this.statusValue
    }
    if (action === 'stop') {
      await this.stopInternal(false)
      return this.statusValue
    }
    if (this.stopping) throw new SimulatorControlError(409, 'Simulator is stopping')
    if (this.started) {
      if (!this.lockClient) throw new SimulatorControlError(409, 'Simulator does not currently own the database lock')
      if (!(await this.runOnce())) throw new SimulatorControlError(409, 'A simulator tick is already in progress')
      return this.statusValue
    }
    if (!(await this.acquireOwnership())) throw new SimulatorControlError(409, 'Another simulator worker owns the database lock')
    try {
      if (!(await this.runOnce())) throw new SimulatorControlError(409, 'A simulator tick is already in progress')
      return this.statusValue
    } finally {
      await this.releaseOwnership()
    }
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    let retryMs = 1_000
    while (!signal.aborted) {
      try {
        if (this.lockClient && !(await this.verifyOwnership())) {
          this.statusValue = 'waiting_for_owner'
          this.resolveStartDecision?.(); this.resolveStartDecision = null
          await delay(retryMs, signal)
          retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
          continue
        }
        if (!this.lockClient && !(await this.acquireOwnership())) {
          this.statusValue = 'waiting_for_owner'
          this.resolveStartDecision?.(); this.resolveStartDecision = null
          await delay(retryMs, signal)
          retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
          continue
        }
        if (signal.aborted) break
        retryMs = 1_000
        if (this.statusValue !== 'running') console.info('Simulator started')
        this.statusValue = 'running'
        this.resolveStartDecision?.(); this.resolveStartDecision = null
        await this.runOnce()
        await delay(this.config.deliveryIntervalMs, signal)
      } catch (error) {
        if (signal.aborted) break
        this.statusValue = 'recovering'
        this.resolveStartDecision?.(); this.resolveStartDecision = null
        console.warn(`Simulator recoverable error (${safeErrorCode(error)}); retrying in ${retryMs}ms`)
        await delay(retryMs, signal)
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
      }
    }
  }

  private async acquireOwnership(): Promise<boolean> {
    const client = await pool.connect()
    try {
      const result = await client.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock($1,$2) AS acquired', [ADVISORY_LOCK_A, ADVISORY_LOCK_B])
      if (!result.rows[0]?.acquired) { client.release(); return false }
      this.lockClient = client
      return true
    } catch (error) { client.release(); throw error }
  }

  private async verifyOwnership(): Promise<boolean> {
    if (!this.lockClient) return false
    try { await this.lockClient.query('SELECT 1'); return true }
    catch {
      this.lockClient.release(true)
      this.lockClient = null
      return false
    }
  }

  private async tick(): Promise<void> {
    const pending = await pool.query<PendingDelivery>('SELECT * FROM simulator_pending_deliveries LIMIT 1')
    if (pending.rows[0]) { await this.deliverPending(pending.rows[0]); return }
    const match = await this.getManagedMatch()
    if (!match) { await this.createSuccessor(); return }
    if (match.status === 'completed') {
      if (!this.transitionReady(match.external_key, this.config.matchBreakMs)) return
      await this.createSuccessor()
      this.transition = null
      return
    }
    if (match.status !== 'live' || match.format !== 'T20') throw new Error('Managed match is not a supported live T20')
    if (match.active_innings_number === null) {
      const key = `${match.external_key}:innings`
      if (!this.transitionReady(key, this.config.inningsBreakMs)) return
      const chase = await activateChaseInnings(match.external_key)
      await this.ensureInningsState(match, chase.inningsNumber, false)
      this.transition = null
      console.info(`Simulator activated innings ${chase.inningsNumber} for ${match.external_key}`)
      return
    }
    this.transition = null
    await this.prepareDelivery(match, match.active_innings_number)
  }

  private transitionReady(key: string, waitMs: number): boolean {
    if (!this.transition || this.transition.key !== key) {
      this.transition = { key, at: this.now() + waitMs }
      return waitMs === 0
    }
    return this.now() >= this.transition.at
  }

  private async getManagedMatch(): Promise<MatchRow | null> {
    const result = await pool.query<MatchRow>(
      `SELECT m.id,m.external_key,m.status,m.format,m.active_innings_number,m.team_a_id,m.team_b_id,
              a.code AS team_a_code,b.code AS team_b_code
         FROM simulator_control c JOIN matches m ON m.id=c.current_match_id
         JOIN teams a ON a.id=m.team_a_id JOIN teams b ON b.id=m.team_b_id
        WHERE c.singleton=true AND m.simulator_managed=true`,
    )
    return result.rows[0] ?? null
  }

  private async roster(teamId: string, teamCode: string, teamName: string): Promise<string[]> {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const ids: string[] = []
      for (let number = 1; number <= 11; number += 1) {
        const key = `krikbuzz-sim-${teamCode.toLowerCase()}-${String(number).padStart(2, '0')}`
        await client.query(
          `INSERT INTO players (name,team_id,simulator_player_key) VALUES ($1,$2,$3)
           ON CONFLICT (simulator_player_key) WHERE simulator_player_key IS NOT NULL DO NOTHING`,
          [`${teamName} Simulated Player ${number}`, teamId, key],
        )
        const player = await client.query<{ id: string; team_id: string | null }>(
          'SELECT id,team_id FROM players WHERE simulator_player_key=$1', [key],
        )
        if (!player.rows[0] || player.rows[0].team_id !== teamId) throw new Error('Simulated roster key belongs to a different team')
        ids.push(player.rows[0].id)
      }
      await client.query('COMMIT')
      return ids
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error }
    finally { client.release() }
  }

  private async ensureInningsState(match: MatchRow, inningsNumber: number, reducedFidelity: boolean): Promise<void> {
    const existingState = await pool.query('SELECT 1 FROM simulator_innings_state WHERE match_id=$1 AND innings_number=$2', [match.id, inningsNumber])
    if (existingState.rowCount) return
    const inningsResult = await pool.query<InningsRow>(
      'SELECT innings_number,batting_team_id,bowling_team_id,runs,wickets,legal_balls_bowled,target_runs,is_complete FROM innings WHERE match_id=$1 AND innings_number=$2',
      [match.id, inningsNumber],
    )
    const innings = inningsResult.rows[0]
    if (!innings) throw new Error('Active innings row is missing')
    const teams = await pool.query<{ id: string; code: string; name: string }>(
      'SELECT id,code,name FROM teams WHERE id=ANY($1::uuid[])', [[innings.batting_team_id, innings.bowling_team_id]],
    )
    const batting = teams.rows.find((team) => team.id === innings.batting_team_id)
    const bowling = teams.rows.find((team) => team.id === innings.bowling_team_id)
    if (!batting || !bowling) throw new Error('Simulator innings teams are unavailable')
    const batters = await this.getRoster(batting)
    const bowlers = await this.getRoster(bowling)
    this.cachedRosters.set(batting.id, batters)
    this.cachedRosters.set(bowling.id, bowlers)
    const deliveries = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM deliveries WHERE match_id=$1 AND innings_id=(SELECT id FROM innings WHERE match_id=$1 AND innings_number=$2)', [match.id, inningsNumber])
    const reduced = reducedFidelity || (innings.wickets > 0 && deliveries.rows[0].count === 0)
    await pool.query(
      `INSERT INTO simulator_innings_state (match_id,innings_number,striker_id,non_striker_id,current_bowler_id,
         next_batter_number,next_bowler_number,reduced_fidelity)
       VALUES ($1,$2,$3,$4,$5,3,2,$6) ON CONFLICT (match_id,innings_number) DO NOTHING`,
      [match.id, inningsNumber, batters[0], batters[1], bowlers[0], reduced],
    )
  }

  private async prepareDelivery(match: MatchRow, inningsNumber: number): Promise<void> {
    const inningsResult = await pool.query<InningsRow>(
      'SELECT innings_number,batting_team_id,bowling_team_id,runs,wickets,legal_balls_bowled,target_runs,is_complete FROM innings WHERE match_id=$1 AND innings_number=$2',
      [match.id, inningsNumber],
    )
    const innings = inningsResult.rows[0]
    if (!innings || innings.is_complete) throw new Error('Managed active innings is unavailable or complete')
    const teams = await pool.query<{ id: string; code: string; name: string }>('SELECT id,code,name FROM teams WHERE id=ANY($1::uuid[])', [[innings.batting_team_id, innings.bowling_team_id]])
    const batting = teams.rows.find((team) => team.id === innings.batting_team_id)
    const bowling = teams.rows.find((team) => team.id === innings.bowling_team_id)
    if (!batting || !bowling) throw new Error('Simulator innings teams are unavailable')
    await this.ensureInningsState(match, inningsNumber, false)
    const stateResult = await pool.query<SimInningsState>('SELECT * FROM simulator_innings_state WHERE match_id=$1 AND innings_number=$2', [match.id, inningsNumber])
    const state = stateResult.rows[0]
    if (!state) throw new Error('Persistent simulator player state is missing')
    const batters = await this.getRoster(batting)
    const bowlers = await this.getRoster(bowling)
    const generated = makeSimulatedDelivery({
      matchKey: match.external_key, inningsNumber, batterId: state.striker_id, bowlerId: state.current_bowler_id,
      forceLegal: state.consecutive_illegal >= this.config.maxConsecutiveIllegal,
      random: this.random,
    })
    const nextState = advanceSimulatorPlayerState(state, generated, { wickets: innings.wickets, legalBalls: innings.legal_balls_bowled }, batters, bowlers)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        `INSERT INTO simulator_pending_deliveries (match_id,innings_number,idempotency_key,payload,state_after)
         VALUES ($1,$2,$3,$4::jsonb,$5::jsonb) ON CONFLICT (match_id) DO NOTHING`,
        [match.id, inningsNumber, generated.idempotencyKey, JSON.stringify(generated), JSON.stringify(nextState)],
      )
      const pending = await client.query<PendingDelivery>('SELECT * FROM simulator_pending_deliveries WHERE match_id=$1 FOR UPDATE', [match.id])
      await client.query('COMMIT')
      if (pending.rows[0]) await this.deliverPending(pending.rows[0])
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error }
    finally { client.release() }
  }

  private cachedRosters = new Map<string, string[]>()

  private async getRoster(team: { id: string; code: string; name: string }): Promise<string[]> {
    const cached = this.cachedRosters.get(team.id)
    if (cached) return cached
    const initialized = await this.roster(team.id, team.code, team.name)
    this.cachedRosters.set(team.id, initialized)
    return initialized
  }

  private async deliverPending(pending: PendingDelivery): Promise<void> {
    const result = await ingestDelivery(pending.payload)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        `UPDATE simulator_innings_state SET striker_id=$3,non_striker_id=$4,current_bowler_id=$5,
           next_batter_number=$6,next_bowler_number=$7,dismissed_player_ids=$8,reduced_fidelity=$9,
           consecutive_illegal=$10,updated_at=now()
         WHERE match_id=$1 AND innings_number=$2`,
        [pending.match_id, pending.innings_number, pending.state_after.striker_id, pending.state_after.non_striker_id,
          pending.state_after.current_bowler_id, pending.state_after.next_batter_number, pending.state_after.next_bowler_number,
          pending.state_after.dismissed_player_ids, pending.state_after.reduced_fidelity, pending.state_after.consecutive_illegal],
      )
      await client.query('DELETE FROM simulator_pending_deliveries WHERE match_id=$1 AND idempotency_key=$2', [pending.match_id, pending.idempotency_key])
      await client.query('COMMIT')
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error }
    finally { client.release() }
    if (result.currentMatchState.status === 'completed') console.info(`Simulator match completed: ${result.matchId}`)
  }

  private async createSuccessor(): Promise<void> {
    const client = await pool.connect()
    let externalKey = ''
    try {
      await client.query('BEGIN')
      const control = await client.query<{ current_match_id: string | null; next_match_number: number }>(
        'SELECT current_match_id,next_match_number FROM simulator_control WHERE singleton=true FOR UPDATE',
      )
      if (!control.rows[0]) throw new Error('Simulator control row is missing; apply migration 006')
      if (control.rows[0].current_match_id) {
        const current = await client.query<{ status: string; simulator_managed: boolean }>('SELECT status,simulator_managed FROM matches WHERE id=$1 FOR UPDATE', [control.rows[0].current_match_id])
        if (current.rows[0]?.simulator_managed && current.rows[0].status !== 'completed') { await client.query('COMMIT'); return }
      }
      let teamA: { id: string; code: string; name: string } | undefined
      let teamB: { id: string; code: string; name: string } | undefined
      let competitionId: string | undefined
      if (control.rows[0].current_match_id) {
        const previous = await client.query<{ competition_id: string; team_a_id: string; team_b_id: string }>(
          'SELECT competition_id,team_a_id,team_b_id FROM matches WHERE id=$1', [control.rows[0].current_match_id],
        )
        if (previous.rows[0]) {
          competitionId = previous.rows[0].competition_id
          const teams = await client.query<{ id: string; code: string; name: string }>(
            'SELECT id,code,name FROM teams WHERE id=ANY($1::uuid[])', [[previous.rows[0].team_a_id, previous.rows[0].team_b_id]],
          )
          teamA = teams.rows.find((team) => team.id === previous.rows[0].team_a_id)
          teamB = teams.rows.find((team) => team.id === previous.rows[0].team_b_id)
        }
      }
      if (!teamA || !teamB || !competitionId) {
        const refs = await client.query<{ id: string; code: string; name: string }>(
          `SELECT id,code,name FROM teams WHERE lower(code) IN ('aus','ind') ORDER BY lower(code)`)
        const comp = await client.query<{ id: string }>(`SELECT id FROM competitions WHERE lower(name)='international t20 series' AND coalesce(season,'')=''`)
        teamA = refs.rows.find((team) => team.code.toLowerCase() === 'aus')
        teamB = refs.rows.find((team) => team.code.toLowerCase() === 'ind')
        competitionId = comp.rows[0]?.id
      }
      if (!teamA || !teamB || !competitionId) throw new Error('Simulator reference teams or competition are missing')
      let number = control.rows[0].next_match_number
      while (true) {
        externalKey = `sim-t20-${String(number).padStart(6, '0')}`
        const collision = await client.query('SELECT 1 FROM matches WHERE external_key=$1 OR (simulator_managed AND simulator_match_number=$2)', [externalKey, number])
        if (!collision.rowCount) break
        number += 1
        if (!Number.isSafeInteger(number) || number > 2_147_483_647) throw new Error('Simulator match numbering is exhausted')
      }
      const batting = number % 2 === 1 ? teamA : teamB
      const bowling = number % 2 === 1 ? teamB : teamA
      const matchResult = await client.query<{ id: string }>(
        `INSERT INTO matches (external_key,competition_id,team_a_id,team_b_id,format,status,data_kind,
           match_label,venue,city,total_overs,active_innings_number,simulator_managed,simulator_match_number)
         VALUES ($1,$2,$3,$4,'T20','live','simulated',$5,'Narendra Modi Stadium','Ahmedabad',20,1,true,$6)
         RETURNING id`,
        [externalKey, competitionId, teamA.id, teamB.id, `Simulated T20 #${number}`, number],
      )
      const matchId = matchResult.rows[0].id
      await client.query(
        `INSERT INTO innings (match_id,innings_number,batting_team_id,bowling_team_id,runs,wickets,legal_balls_bowled,
           target_runs,overs_limit,extras_wides,extras_no_balls,extras_byes,extras_leg_byes,is_complete)
         VALUES ($1,1,$2,$3,0,0,0,NULL,20,0,0,0,0,false)`, [matchId, batting.id, bowling.id],
      )
      const batterIds = await this.ensureRosterWithin(client, batting)
      const bowlerIds = await this.ensureRosterWithin(client, bowling)
      await client.query(
        `INSERT INTO simulator_innings_state (match_id,innings_number,striker_id,non_striker_id,current_bowler_id,
           next_batter_number,next_bowler_number,reduced_fidelity)
         VALUES ($1,1,$2,$3,$4,3,2,false)`, [matchId, batterIds[0], batterIds[1], bowlerIds[0]],
      )
      await client.query('UPDATE simulator_control SET current_match_id=$1,next_match_number=$2,updated_at=now() WHERE singleton=true', [matchId, number + 1])
      await client.query('COMMIT')
      this.cachedRosters.set(bowling.id, bowlerIds)
      this.cachedRosters.set(batting.id, batterIds)
      this.transition = null
      console.info(`Simulator successor match created: ${externalKey}`)
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error }
    finally { client.release() }
  }

  private async ensureRosterWithin(client: PoolClient, team: { id: string; code: string; name: string }): Promise<string[]> {
    const ids: string[] = []
    for (let number = 1; number <= 11; number += 1) {
      const key = `krikbuzz-sim-${team.code.toLowerCase()}-${String(number).padStart(2, '0')}`
      await client.query(`INSERT INTO players (name,team_id,simulator_player_key) VALUES ($1,$2,$3)
        ON CONFLICT (simulator_player_key) WHERE simulator_player_key IS NOT NULL DO NOTHING`,
      [`${team.name} Simulated Player ${number}`, team.id, key])
      const found = await client.query<{ id: string; team_id: string | null }>('SELECT id,team_id FROM players WHERE simulator_player_key=$1', [key])
      if (!found.rows[0] || found.rows[0].team_id !== team.id) throw new Error('Simulated roster key belongs to a different team')
      ids.push(found.rows[0].id)
    }
    return ids
  }
}

export const simulator = new PersistentMatchSimulator()
