import { CommentaryWorker } from './commentary-worker'
import { sharedOllamaInference } from './ai-runtime'
import { findPendingCommentaryJobs, getCommentaryDeliveryFacts, markCommentaryJobFailed, persistDeliveryCommentary } from '../repositories/match.repository'

/** One process worker; in-memory queue only holds bounded wake-up references. */
export const commentaryWorker = new CommentaryWorker({ provider: sharedOllamaInference, repository: {
  findPendingCommentaryJobs, getCommentaryDeliveryFacts, markCommentaryJobFailed, persistDeliveryCommentary,
} })
