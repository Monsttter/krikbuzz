import type { SafeUser } from '../auth/user.repository'

declare global {
  namespace Express {
    interface Request { authUser?: SafeUser }
  }
}

export {}
