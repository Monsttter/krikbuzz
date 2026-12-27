import type { UserRole } from './user.repository'

export function hasRole(actual: UserRole, required: UserRole): boolean {
  return actual === required || (required === 'user' && actual === 'admin')
}
