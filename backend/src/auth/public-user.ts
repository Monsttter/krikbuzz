export interface PublicUser {
  id: string
  email: string
  displayName: string
  role: 'user' | 'admin'
  createdAt: string
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`User ${name} is invalid`)
  return value
}

/** Explicit runtime allowlist. Never serialize an internal auth/database record by spreading it. */
export function serializePublicUser(value: unknown): PublicUser {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('User record is invalid')
  const record = value as Record<string, unknown>
  const role = record.role
  if (role !== 'user' && role !== 'admin') throw new Error('User role is invalid')
  const created = record.createdAt ?? record.created_at
  const createdAt = created instanceof Date ? created.toISOString() : requiredString(created, 'createdAt')
  return {
    id: requiredString(record.id, 'id'),
    email: requiredString(record.email, 'email'),
    displayName: requiredString(record.displayName ?? record.display_name, 'displayName'),
    role,
    createdAt,
  }
}
