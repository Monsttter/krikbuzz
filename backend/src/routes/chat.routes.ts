import { Router, type RequestHandler } from 'express'
import { pool } from '../config/database'
import { createChatController, validateChatBody } from '../controllers/chat.controller'
import { requireAuth } from '../middleware/auth'
import { createChatRateLimitMiddleware } from '../middleware/chat-rate-limit'
import { createChatService } from '../services/chat.service'
import { createConfiguredChatModerationProvider } from '../services/gemini-chat-moderation'
import { createDecisionsModerationProvider } from '../services/gemini-decisions-moderation'
import { GoogleServiceAccountAccessTokenProvider } from '../services/google-cloud-access-token'
import { UnconfiguredChatModerationProvider, type ChatModerationProvider } from '../services/chat-moderation'
import type { ChatService } from '../services/chat.service'
import { aiRuntimeConfiguration, sharedOllamaInference } from '../services/ai-runtime'

export function createChatRoutes(
  service: ChatService,
  rateLimit = createChatRateLimitMiddleware(),
  authenticate: RequestHandler = requireAuth,
) {
  const router = Router()
  const controller = createChatController(service)
  router.get('/:matchKey/chat', controller.history)
  router.post('/:matchKey/chat', authenticate, validateChatBody(), rateLimit, controller.submit)
  return router
}

const moderationConfiguration = aiRuntimeConfiguration
function runtimeModerationProvider(): ChatModerationProvider {
  if (moderationConfiguration.provider === 'gemini-decisions' && moderationConfiguration.credentialsPath) {
    return createDecisionsModerationProvider(moderationConfiguration, new GoogleServiceAccountAccessTokenProvider(moderationConfiguration.credentialsPath))
  }
  if (moderationConfiguration.provider === 'gemini-generate-content' && moderationConfiguration.legacyGenerateContent) {
    return createConfiguredChatModerationProvider(moderationConfiguration.legacyGenerateContent)
  }
  if (moderationConfiguration.provider === 'ollama' && sharedOllamaInference) return sharedOllamaInference
  console.info(`[ai-moderation] configured ${JSON.stringify({ enabled: false, reason: moderationConfiguration.issue ?? 'disabled' })}`)
  return new UnconfiguredChatModerationProvider()
}

const productionChatService = createChatService({
  pool,
  moderation: runtimeModerationProvider(),
  moderationTimeoutMs: moderationConfiguration.requestTimeoutMs,
})
const chatRoutes = createChatRoutes(productionChatService)
export default chatRoutes
