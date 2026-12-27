import { loadChatModerationConfiguration } from '../config/ai'
import { createOllamaInferenceProvider } from './ollama-chat-moderation'

/** One process-wide provider/scheduler shared by moderation, Ask and commentary. */
export const aiRuntimeConfiguration = loadChatModerationConfiguration()
export const sharedOllamaInference = createOllamaInferenceProvider(aiRuntimeConfiguration)
