import { Router } from 'express'
import { balls, commentary, listMatches, matchDetails, scorecard, simulatorStatus, stats } from '../controllers/match.controller'
import { createPrediction, currentPrediction, matchLeaderboard } from '../controllers/prediction.controller'
import { requireAuth, optionalAuth } from '../middleware/auth'
import { predictionSubmissionRateLimit } from '../middleware/prediction-rate-limit'
import { askMatch } from '../controllers/ask.controller'
import { askRateLimit } from '../middleware/ask-rate-limit'

const matchRoutes = Router()

matchRoutes.get('/', listMatches)
matchRoutes.get('/simulator/status', simulatorStatus)
matchRoutes.get('/:matchKey/scorecard', scorecard)
matchRoutes.get('/:matchKey/balls', balls)
matchRoutes.get('/:matchKey/commentary', commentary)
matchRoutes.get('/:matchKey/stats', stats)
matchRoutes.get('/:matchKey/predictions/current', optionalAuth, currentPrediction)
matchRoutes.post('/:matchKey/predictions', requireAuth, predictionSubmissionRateLimit, createPrediction)
matchRoutes.get('/:matchKey/leaderboard', matchLeaderboard)
matchRoutes.post('/:matchKey/ask', requireAuth, askRateLimit, askMatch)
matchRoutes.get('/:matchKey', matchDetails)

export default matchRoutes
