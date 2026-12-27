export type AiConfigurationIssue = 'disabled' | 'unsupported_provider' | 'missing_gemini_configuration' | 'invalid_limits'

export interface AiConfiguration {
  enabled: boolean
  provider: 'gemini' | 'disabled'
  apiKey?: string
  moderationModel?: string
  requestTimeoutMs: number
  maxConcurrentRequests: number
  moderationMaxRequestsPerMinute: number
  issue?: AiConfigurationIssue
}

export type ModerationProviderSelection = 'disabled' | 'gemini-generate-content' | 'gemini-decisions' | 'ollama'

export interface ChatModerationConfiguration {
  provider: ModerationProviderSelection
  issue?: string
  requestTimeoutMs: number
  maxQueueWaitMs?: number
  maxConcurrentRequests: number
  maxRequestsPerMinute: number
  maxRequestsPerDay: number
  maxInputTokensPerMinute: number
  model?: string
  projectId?: string
  location?: 'global' | 'us' | 'eu'
  credentialsPath?: string
  ollamaBaseUrl?: string
  ollamaKeepAlive?: string
  ollamaNumCtx?: number
  ollamaModel?: string
  legacyGenerateContent?: AiConfiguration
}

function boundedInteger(value: string | undefined, fallback: number, minimum: number, maximum: number): number | null {
  if (value === undefined || value.trim() === '') return fallback
  if (!/^\d+$/.test(value.trim())) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null
}

export function loadAiConfiguration(env: NodeJS.ProcessEnv = process.env): AiConfiguration {
  const requestTimeoutMs = boundedInteger(env.AI_REQUEST_TIMEOUT_MS, 6_000, 500, 30_000)
  const maxConcurrentRequests = boundedInteger(env.AI_MAX_CONCURRENT_REQUESTS, 4, 1, 20)
  const moderationMaxRequestsPerMinute = boundedInteger(env.AI_MODERATION_MAX_REQUESTS_PER_MINUTE, 10, 1, 1_000)
  const safeLimits = {
    requestTimeoutMs: requestTimeoutMs ?? 6_000,
    maxConcurrentRequests: maxConcurrentRequests ?? 4,
    moderationMaxRequestsPerMinute: moderationMaxRequestsPerMinute ?? 10,
  }

  if (requestTimeoutMs === null || maxConcurrentRequests === null || moderationMaxRequestsPerMinute === null) {
    return { enabled: false, provider: 'disabled', ...safeLimits, issue: 'invalid_limits' }
  }

  const selected = (env.AI_PROVIDER ?? 'disabled').trim().toLowerCase()
  if (selected === 'disabled' || selected === '') {
    return { enabled: false, provider: 'disabled', ...safeLimits, issue: 'disabled' }
  }
  if (selected !== 'gemini') {
    return { enabled: false, provider: 'disabled', ...safeLimits, issue: 'unsupported_provider' }
  }

  const apiKey = env.GEMINI_API_KEY?.trim()
  const moderationModel = env.GEMINI_MODERATION_MODEL?.trim()
  if (!apiKey || !moderationModel || !/^[A-Za-z0-9._-]{1,100}$/.test(moderationModel)) {
    return { enabled: false, provider: 'disabled', ...safeLimits, issue: 'missing_gemini_configuration' }
  }

  return {
    enabled: true,
    provider: 'gemini',
    apiKey,
    moderationModel,
    ...safeLimits,
  }
}

export function loadChatModerationConfiguration(env: NodeJS.ProcessEnv = process.env): ChatModerationConfiguration {
  const selected = env.AI_MODERATION_PROVIDER?.trim().toLowerCase() ||
    (env.AI_PROVIDER?.trim().toLowerCase() === 'ollama' ? 'ollama' : '')
  const ollamaSelected = selected === 'ollama'
  const requestTimeoutMs = boundedInteger(env.AI_REQUEST_TIMEOUT_MS, ollamaSelected ? 30_000 : 6_000, 500, 30_000)
  const maxConcurrentRequests = boundedInteger(env.AI_MAX_CONCURRENT_REQUESTS, ollamaSelected ? 1 : 4, 1, 20)
  const maxQueueWaitMs = boundedInteger(env.AI_MAX_QUEUE_WAIT_MS, 5_000, 100, 30_000)
  const maxRequestsPerMinute = boundedInteger(env.AI_MODERATION_MAX_REQUESTS_PER_MINUTE, 60, 1, 199)
  const maxRequestsPerDay = boundedInteger(env.AI_MODERATION_MAX_REQUESTS_PER_DAY, 8_000, 1, 9_999)
  const maxInputTokensPerMinute = boundedInteger(env.AI_MODERATION_MAX_INPUT_TOKENS_PER_MINUTE, 40_000, 1_000, 49_000)
  const limits = {
    requestTimeoutMs: requestTimeoutMs ?? 6_000,
    maxQueueWaitMs: maxQueueWaitMs ?? 5_000,
    maxConcurrentRequests: maxConcurrentRequests ?? 4,
    maxRequestsPerMinute: maxRequestsPerMinute ?? 60,
    maxRequestsPerDay: maxRequestsPerDay ?? 8_000,
    maxInputTokensPerMinute: maxInputTokensPerMinute ?? 40_000,
  }
  if ([requestTimeoutMs, maxConcurrentRequests, maxQueueWaitMs, maxRequestsPerMinute, maxRequestsPerDay, maxInputTokensPerMinute].some((value) => value === null)) {
    return { provider: 'disabled', issue: 'invalid_limits', ...limits }
  }

  if (!selected) {
    const legacy = loadAiConfiguration(env)
    if (legacy.enabled) return { provider: 'gemini-generate-content', ...limits, legacyGenerateContent: legacy }
    return { provider: 'disabled', issue: legacy.issue ?? 'disabled', ...limits }
  }
  if (selected === 'disabled') return { provider: 'disabled', issue: 'disabled', ...limits }
  if (selected === 'gemini-generate-content') {
    const legacy = loadAiConfiguration({ ...env, AI_PROVIDER: 'gemini' })
    if (!legacy.enabled) return { provider: 'disabled', issue: legacy.issue ?? 'missing_gemini_configuration', ...limits }
    return { provider: selected, ...limits, legacyGenerateContent: legacy }
  }
  if (selected === 'ollama') {
    const model = (env.OLLAMA_MODEL ?? 'qwen2.5:1.5b').trim()
    const keepAlive = (env.OLLAMA_KEEP_ALIVE ?? '30m').trim()
    const numCtx = boundedInteger(env.OLLAMA_NUM_CTX, 2048, 512, 8192)
    const baseText = (env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').trim()
    let url: URL | null = null
    try { url = new URL(baseText) } catch { /* Invalid trusted configuration fails closed. */ }
    const loopback = url && url.protocol === 'http:' && !url.username && !url.password && !url.search && !url.hash &&
      url.pathname === '/' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (!model || model.length > 100 || !/^[A-Za-z0-9._:-]+$/.test(model) ||
        !/^(\d+(ms|s|m|h)|-1)$/.test(keepAlive) || numCtx === null || !loopback) {
      return { provider: 'disabled', issue: 'invalid_ollama_configuration', ...limits }
    }
    return { provider: 'ollama', ...limits, model, ollamaModel: model, ollamaBaseUrl: url!.origin, ollamaKeepAlive: keepAlive, ollamaNumCtx: numCtx }
  }
  if (selected !== 'gemini-decisions') return { provider: 'disabled', issue: 'unsupported_provider', ...limits }

  const projectId = env.GEMINI_PROJECT_ID?.trim()
  const model = (env.GEMINI_DECISION_MODEL ?? 'gemini-decision-2').trim()
  const location = (env.GEMINI_DECISION_LOCATION ?? 'global').trim().toLowerCase()
  const credentialsPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  if (!projectId || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) ||
      !model || !/^[A-Za-z0-9._-]{1,100}$/.test(model) ||
      (location !== 'global' && location !== 'us' && location !== 'eu') || !credentialsPath) {
    return { provider: 'disabled', issue: 'missing_decisions_configuration', ...limits }
  }
  return {
    provider: 'gemini-decisions', ...limits, projectId, model,
    location: location as 'global' | 'us' | 'eu', credentialsPath,
  }
}
