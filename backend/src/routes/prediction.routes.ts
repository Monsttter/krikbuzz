import { Router } from 'express'
import { globalLeaderboard, myPredictionHistory } from '../controllers/prediction.controller'
import { requireAuth } from '../middleware/auth'

const predictionRoutes = Router()
// Mounted at /api in app.ts; this preserves the documented /api/predictions/me path.
predictionRoutes.get('/predictions/me', requireAuth, myPredictionHistory)
predictionRoutes.get('/leaderboard', globalLeaderboard)

export default predictionRoutes
