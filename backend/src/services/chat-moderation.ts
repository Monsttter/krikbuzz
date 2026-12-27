export type ChatRejectionCategory = 'inappropriate' | 'spam' | 'other'
export type ChatModerationDecision =
  | { status: 'approved' }
  | { status: 'rejected'; category: ChatRejectionCategory }
  | { status: 'unavailable' }

export interface ChatModerationProvider {
  moderate(input: { text: string; signal: AbortSignal }): Promise<ChatModerationDecision>
}

/** Production remains closed until Phase 6B injects a real provider. */
export class UnconfiguredChatModerationProvider implements ChatModerationProvider {
  async moderate(): Promise<ChatModerationDecision> { return { status: 'unavailable' } }
}

export async function moderateWithTimeout(
  provider: ChatModerationProvider,
  text: string,
  timeoutMs = 2_000,
): Promise<ChatModerationDecision> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<ChatModerationDecision>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve({ status: 'unavailable' })
    }, timeoutMs)
  })
  const request = Promise.resolve().then(() => provider.moderate({ text, signal: controller.signal })).catch(() => ({ status: 'unavailable' as const }))
  try {
    const decision = await Promise.race([request, timeout])
    if (!decision || typeof decision !== 'object' ||
        (decision.status !== 'approved' && decision.status !== 'unavailable' &&
          !(decision.status === 'rejected' && ['inappropriate', 'spam', 'other'].includes(decision.category)))) {
      return { status: 'unavailable' }
    }
    return decision
  } finally {
    if (timer) clearTimeout(timer)
    controller.abort()
  }
}
