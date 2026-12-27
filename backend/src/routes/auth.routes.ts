import { Router } from 'express'
import { currentUser, login, signup } from '../controllers/auth.controller'
import { loginRateLimit, signupRateLimit } from '../middleware/auth-rate-limit'
import { requireAuth } from '../middleware/auth'

const authRoutes = Router()
authRoutes.post('/signup', signupRateLimit, signup)
authRoutes.post('/login', loginRateLimit, login)
authRoutes.get('/me', requireAuth, currentUser)
export default authRoutes
