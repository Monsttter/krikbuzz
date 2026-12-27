import 'dotenv/config'
import { Pool } from 'pg'

const databaseUrl = process.env.DATABASE_URL

export const pool = new Pool({
  ...(databaseUrl ? { connectionString: databaseUrl } : {}),
  ...(databaseUrl?.includes('supabase')
    ? { ssl: { rejectUnauthorized: false } }
    : {}),
  connectionTimeoutMillis: 5_000,
})

export function assertDatabaseConfigured(): void {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not configured')
  }
}
