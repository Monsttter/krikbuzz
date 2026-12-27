export interface CommittedDeliveryNotice {
  matchId: string
  sequence: number
}

export type DeliveryNoticeListener = (notice: CommittedDeliveryNotice) => void | Promise<void>

export class CommittedDeliveryBus {
  private readonly listeners = new Set<DeliveryNoticeListener>()

  subscribe(listener: DeliveryNoticeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  publish(notice: CommittedDeliveryNotice): void {
    for (const listener of [...this.listeners]) {
      queueMicrotask(() => {
        try {
          void Promise.resolve(listener(notice)).catch(() => undefined)
        } catch {
          // Notifications are wake-up hints; failures cannot affect committed writes.
        }
      })
    }
  }

  get listenerCount(): number {
    return this.listeners.size
  }
}

export const committedDeliveryBus = new CommittedDeliveryBus()

export async function commitThenNotify(
  commit: () => Promise<unknown>,
  notice: CommittedDeliveryNotice,
  bus: CommittedDeliveryBus = committedDeliveryBus,
): Promise<void> {
  await commit()
  bus.publish(notice)
}
