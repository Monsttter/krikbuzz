import type { PublicUser } from '@/lib/api/types'

export function parsePublicUser(value: unknown): PublicUser {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Authentication service returned an invalid user.')
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || typeof record.email !== 'string' || typeof record.displayName !== 'string' ||
      (record.role !== 'user' && record.role !== 'admin') || typeof record.createdAt !== 'string') {
    throw new Error('Authentication service returned an invalid user.')
  }
  return { id: record.id, email: record.email, displayName: record.displayName, role: record.role, createdAt: record.createdAt }
}

export function parseSessionUser(value: unknown): PublicUser | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('user' in value)) {
    throw new Error('Authentication service returned an invalid session response.')
  }
  const user = (value as Record<string, unknown>).user
  return user === null ? null : parsePublicUser(user)
}
