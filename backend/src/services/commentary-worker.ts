import { committedDeliveryBus, type CommittedDeliveryBus } from '../realtime/committed-delivery-bus'
import { committedCommentaryBus, type CommittedCommentaryBus } from '../realtime/committed-commentary-bus'
import type { CommentaryDeliveryFacts } from '../repositories/match.repository'
import type { OllamaInferenceProvider } from './ollama-chat-moderation'
import { generateCommentary, deterministicCommentary, COMMENTARY_SYSTEM_PROMPT } from './commentary-generation'

export interface CommentaryWorkerRepository {
  findPendingCommentaryJobs(limit?: number): Promise<Array<{ matchKey: string; sequence: number }>>
  getCommentaryDeliveryFacts(matchKey: string, sequence: number): Promise<CommentaryDeliveryFacts | null>
  persistDeliveryCommentary(facts: CommentaryDeliveryFacts, text: string, source: 'ai_assisted_template' | 'deterministic'): Promise<{ created: boolean; item: import('../types/match-api').CommentaryDto } | null>
  markCommentaryJobFailed(matchKey: string, sequence: number): Promise<void>
}
export { deterministicCommentary, COMMENTARY_SYSTEM_PROMPT }

export class CommentaryWorker {
  private readonly queued = new Map<string, { matchKey: string; sequence: number }>()
  private running = false
  private started = false
  private activeController: AbortController | null = null
  private activeKey: string | null = null
  private unsubscribe: (() => void) | null = null
  private drainPromise: Promise<void> | null = null
  private recoveryTimer: ReturnType<typeof setInterval> | null = null
  private recoveryRunning = false
  private recoveryFailures = 0
  private recoveryPaused = false
  private readonly failedKeys = new Set<string>()
  constructor(private readonly options: {
    provider: Pick<OllamaInferenceProvider, 'generate'> | null
    repository: CommentaryWorkerRepository
    deliveryBus?: CommittedDeliveryBus
    commentaryBus?: CommittedCommentaryBus
    capacity?: number
  }) {}

  start(): void {
    if (this.started) return
    this.started = true
    this.running = true
    this.unsubscribe = (this.options.deliveryBus ?? committedDeliveryBus).subscribe((event) => this.enqueue({ matchKey: event.matchId, sequence: event.sequence }))
    // Initial recovery is capped at 20 recent durable jobs; ongoing scans fill the bounded queue.
    void this.recover()
    this.recoveryTimer = setInterval(() => { void this.recover() }, 5_000)
    this.recoveryTimer.unref?.()
  }

  enqueue(event: { matchKey: string; sequence: number }): void {
    if (!this.running || !Number.isSafeInteger(event.sequence) || event.sequence < 1) return
    const id = `${event.matchKey}:${event.sequence}`
    if (this.queued.has(id) || this.activeKey === id || this.failedKeys.has(id) || this.queued.size >= (this.options.capacity ?? 128)) return
    this.queued.set(id, event)
    if (!this.drainPromise) this.drainPromise = this.drain().finally(() => { this.drainPromise = null; if (this.queued.size) this.enqueueDrain() })
  }
  private enqueueDrain(): void { if (!this.drainPromise) this.drainPromise = this.drain().finally(() => { this.drainPromise = null; if (this.queued.size) this.enqueueDrain() }) }

  private async recover(): Promise<void> {
    if (!this.running || this.recoveryPaused || this.recoveryRunning) return
    this.recoveryRunning = true
    try {
      const events = await this.options.repository.findPendingCommentaryJobs(20)
      this.recoveryFailures = 0
      for (const event of events) this.enqueue(event)
    } catch {
      this.recoveryFailures += 1
      if (this.recoveryFailures >= 3) this.recoveryPaused = true
    } finally { this.recoveryRunning = false }
  }

  private async drain(): Promise<void> {
    while (this.running && this.queued.size) {
      const [id, event] = this.queued.entries().next().value as [string, { matchKey: string; sequence: number }]
      this.queued.delete(id)
      this.activeKey = id
      try { await this.process(event) } finally { this.activeKey = null }
    }
  }

  private async process(event: { matchKey: string; sequence: number }): Promise<void> {
    const repo = this.options.repository
    try {
      const facts = await repo.getCommentaryDeliveryFacts(event.matchKey, event.sequence)
      if (!facts) { await repo.markCommentaryJobFailed(event.matchKey, event.sequence); return }
      let generated = await generateCommentary(facts, null)
      if (this.options.provider && this.running) {
        this.activeController = new AbortController()
        try { generated = await generateCommentary(facts, this.options.provider, this.activeController.signal) }
        finally { this.activeController = null }
      }
      const persisted = await repo.persistDeliveryCommentary(facts, generated.text, generated.source)
      if (!persisted) { await repo.markCommentaryJobFailed(event.matchKey, event.sequence); return }
      if (persisted.created) (this.options.commentaryBus ?? committedCommentaryBus).publish({ matchKey: event.matchKey, item: persisted.item })
    } catch {
      // A failed item stays durable for a later process; this process does not retry it.
      const id = `${event.matchKey}:${event.sequence}`
      if (this.failedKeys.size < 512) this.failedKeys.add(id)
      else this.recoveryPaused = true
      await repo.markCommentaryJobFailed(event.matchKey, event.sequence).catch(() => undefined)
      this.activeController = null
    }
  }

  async stop(): Promise<void> {
    if (!this.started) return
    this.running = false
    if (this.recoveryTimer) clearInterval(this.recoveryTimer)
    this.recoveryTimer = null
    this.unsubscribe?.(); this.unsubscribe = null
    this.queued.clear()
    this.activeController?.abort(new Error('Commentary worker shutting down'))
    await this.drainPromise?.catch(() => undefined)
    this.started = false
  }
}
