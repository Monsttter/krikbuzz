import type { QueryResultRow } from 'pg'
import { pool } from '../config/database'
import { serializePublicUser, type PublicUser } from './public-user'

export type UserRole = 'user' | 'admin'
export type SafeUser = PublicUser

interface UserRow extends QueryResultRow {
  id: string
  email: string
  display_name: string
  password_hash: string
  role: UserRole
  is_active: boolean
  created_at: Date
}

export async function createUser(input: { email: string; displayName: string; passwordHash: string; role?: UserRole }): Promise<SafeUser> {
  const result = await pool.query<UserRow>(
    `INSERT INTO users(email,display_name,password_hash,role)
     VALUES($1,$2,$3,$4) RETURNING id,email,display_name,password_hash,role,is_active,created_at`,
    [input.email, input.displayName, input.passwordHash, input.role ?? 'user'],
  )
  return serializePublicUser(result.rows[0])
}

export async function findUserByEmail(email: string): Promise<(SafeUser & { passwordHash: string; isActive: boolean }) | null> {
  const result = await pool.query<UserRow>('SELECT id,email,display_name,password_hash,role,is_active,created_at FROM users WHERE email=$1', [email])
  const row = result.rows[0]
  return row ? {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    createdAt: row.created_at.toISOString(),
    passwordHash: row.password_hash,
    isActive: row.is_active,
  } : null
}

export async function findActiveUserById(id: string): Promise<SafeUser | null> {
  const result = await pool.query<UserRow>(
    'SELECT id,email,display_name,password_hash,role,is_active,created_at FROM users WHERE id=$1 AND is_active=true', [id],
  )
  return result.rows[0] ? serializePublicUser(result.rows[0]) : null
}
