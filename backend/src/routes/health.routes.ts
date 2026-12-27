import { Router } from 'express'
import { getDatabaseHealth, getHealth } from '../controllers/health.controller'

const healthRoutes = Router()

healthRoutes.get('/health', getHealth)
healthRoutes.get('/health/db', getDatabaseHealth)

export default healthRoutes
