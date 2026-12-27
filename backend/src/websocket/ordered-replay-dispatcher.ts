import type { MatchBallDto } from '../types/match-api'

export interface ReplaySource {
  getReplayBoundary(matchId: string): Promise<{ matchId: string; lastSequence: number }>
  getBallsThrough(matchId: string, since: number, limit: number, throughSequence: number): Promise<{ balls: MatchBallDto[]; hasMore: boolean }>
  getBalls(matchId: string, since: number, limit: number): Promise<{ balls: MatchBallDto[]; lastSequence: number; hasMore: boolean }>
}

export interface ReplayCallbacks {
  subscribed(matchId: string, since: number, replayThrough: number): boolean
  ball(matchId: string, delivery: MatchBallDto): boolean
  replayComplete(matchId: string, throughSequence: number, lastSentSequence: number): boolean
  failed(error: ReplayDispatchError): void
}

export class ReplayDispatchError extends Error {
  constructor(
    public readonly code: 'cursor_ahead' | 'sequence_gap' | 'slow_consumer' | 'replay_unavailable',
    message: string,
    public readonly highWater?: number,
  ) {
    super(message)
    this.name = 'ReplayDispatchError'
  }
}

export class OrderedReplayDispatcher {
  private replayThrough: number | null = null
  private replayDone = false
  private draining = false
  private dirty = false
  private closed = false
  private started = false

  constructor(
    private readonly matchId: string,
    private readonly since: number,
    private readonly pageSize: number,
    private readonly source: ReplaySource,
    private readonly callbacks: ReplayCallbacks,
    private lastSent = since,
  ) {}

  get lastSentSequence(): number { return this.lastSent }
  get isClosed(): boolean { return this.closed }

  async start(): Promise<void> {
    if (this.started || this.closed) return
    const boundary = await this.source.getReplayBoundary(this.matchId)
    if (this.since > boundary.lastSequence) {
      throw new ReplayDispatchError('cursor_ahead', 'Sequence cursor is ahead of the match history', boundary.lastSequence)
    }
    this.replayThrough = boundary.lastSequence
    if (!this.callbacks.subscribed(this.matchId, this.since, boundary.lastSequence)) {
      throw new ReplayDispatchError('slow_consumer', 'Connection cannot accept subscription metadata')
    }
    this.started = true
    this.dirty = true
    await this.drain()
  }

  wake(): void {
    if (this.closed) return
    this.dirty = true
    if (this.started && !this.draining) this.kick()
  }

  close(): void {
    this.closed = true
    this.dirty = false
  }

  private kick(): void {
    void this.drain().catch((error: unknown) => {
      this.fail(error)
    })
  }

  private async drain(): Promise<void> {
    if (this.closed) return
    if (this.draining) {
      this.dirty = true
      return
    }
    this.draining = true
    try {
      do {
        this.dirty = false
        await this.replayBoundaryEvents()
        await this.catchUpLiveEvents()
      } while (this.dirty && !this.closed)
    } catch (error) {
      this.fail(error)
    } finally {
      this.draining = false
      if (this.dirty && !this.closed && this.started) this.kick()
    }
  }

  private async replayBoundaryEvents(): Promise<void> {
    if (this.replayDone || this.closed) return
    const boundary = this.replayThrough
    if (boundary === null) throw new ReplayDispatchError('replay_unavailable', 'Replay boundary is unavailable')
    while (this.lastSent < boundary && !this.closed) {
      const page = await this.source.getBallsThrough(this.matchId, this.lastSent, this.pageSize, boundary)
      if (!page.balls.length) throw new ReplayDispatchError('sequence_gap', 'Delivery history contains a sequence gap')
      this.sendOrdered(page.balls)
    }
    if (this.lastSent !== boundary) throw new ReplayDispatchError('sequence_gap', 'Delivery history did not reach the replay boundary')
    if (!this.callbacks.replayComplete(this.matchId, boundary, this.lastSent)) {
      throw new ReplayDispatchError('slow_consumer', 'Connection cannot accept replay boundary')
    }
    this.replayDone = true
  }

  private async catchUpLiveEvents(): Promise<void> {
    if (!this.replayDone || this.closed) return
    while (!this.closed) {
      const page = await this.source.getBalls(this.matchId, this.lastSent, this.pageSize)
      if (!page.balls.length) {
        if (page.lastSequence > this.lastSent) throw new ReplayDispatchError('sequence_gap', 'Delivery history contains a sequence gap')
        return
      }
      this.sendOrdered(page.balls)
      if (page.hasMore) continue
      if (page.lastSequence > this.lastSent) throw new ReplayDispatchError('sequence_gap', 'Delivery history contains a sequence gap')
      return
    }
  }

  private sendOrdered(balls: MatchBallDto[]): void {
    for (const delivery of balls) {
      if (delivery.sequence <= this.lastSent) continue
      if (delivery.sequence !== this.lastSent + 1) {
        throw new ReplayDispatchError('sequence_gap', 'Delivery history contains a sequence gap')
      }
      if (!this.callbacks.ball(this.matchId, delivery)) {
        throw new ReplayDispatchError('slow_consumer', 'Connection cannot accept delivery events')
      }
      this.lastSent = delivery.sequence
    }
  }

  private fail(error: unknown): void {
    if (this.closed) return
    this.closed = true
    this.dirty = false
    try {
      if (error instanceof ReplayDispatchError) this.callbacks.failed(error)
      else this.callbacks.failed(new ReplayDispatchError('replay_unavailable', 'Match replay is temporarily unavailable'))
    } catch {
      // A broken client callback must not create an unhandled dispatcher rejection.
    }
  }
}
