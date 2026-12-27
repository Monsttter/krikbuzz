import { Router } from 'express'
import { simulate } from '../controllers/admin.controller'
import { requireAdmin, requireAuth } from '../middleware/auth'

const adminRoutes = Router()
adminRoutes.post('/simulate', requireAuth, requireAdmin, simulate)
export default adminRoutes
