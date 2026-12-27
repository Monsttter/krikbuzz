import express from 'express'
import healthRoutes from './routes/health.routes'
import matchRoutes from './routes/match.routes'
import authRoutes from './routes/auth.routes'
import adminRoutes from './routes/admin.routes'
import predictionRoutes from './routes/prediction.routes'
import chatRoutes from './routes/chat.routes'
import { handleApiError } from './middleware/api-error'

const app = express()

app.use(express.json({ limit: '16kb' }))
app.use('/api', healthRoutes)
app.use('/api/auth', authRoutes)
app.use('/api/admin', adminRoutes)
app.use('/api', predictionRoutes)
app.use('/api/matches', chatRoutes)
app.use('/api/matches', matchRoutes)
app.use(handleApiError)

export default app
