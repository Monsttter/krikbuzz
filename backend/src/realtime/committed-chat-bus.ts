import type { PublicChatMessage } from '../types/chat'

export interface CommittedChatNotice { matchKey: string; message: PublicChatMessage }
export type ChatNoticeListener = (notice: CommittedChatNotice) => void | Promise<void>

/** Process-local post-commit wake-up bus. Phase 6C will attach the WS room publisher. */
export class CommittedChatBus {
  private readonly listeners = new Set<ChatNoticeListener>()

  subscribe(listener: ChatNoticeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  publish(notice: CommittedChatNotice): void {
    for (const listener of [...this.listeners]) {
      queueMicrotask(() => {
        try { void Promise.resolve(listener(notice)).catch(() => undefined) }
        catch { /* A post-commit notification cannot affect the persisted message. */ }
      })
    }
  }

  get listenerCount(): number { return this.listeners.size }
}

export const committedChatBus = new CommittedChatBus()
