import type { CommentaryDto } from '../types/match-api'

export interface CommittedCommentaryNotice { matchKey: string; item: CommentaryDto }
type Listener = (notice: CommittedCommentaryNotice) => void

/** Post-commit-only notifications. Commentary identity is independent of ball sequence. */
export class CommittedCommentaryBus {
  private readonly listeners = new Set<Listener>()
  subscribe(listener: Listener): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  publish(notice: CommittedCommentaryNotice): void {
    for (const listener of [...this.listeners]) queueMicrotask(() => { try { listener(notice) } catch { /* committed data remains authoritative */ } })
  }
}
export const committedCommentaryBus = new CommittedCommentaryBus()
