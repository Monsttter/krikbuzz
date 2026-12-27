import type { PoolClient } from 'pg'
import { pool } from '../config/database'

const { runner } = require('node-pg-migrate') as {
  runner: (options: {
    dbClient: PoolClient
    dir: string
    direction: 'up' | 'down'
    migrationsTable: string
    migrationsSchema: string
    schema: string
    singleTransaction: boolean
    checkOrder: boolean
    verbose: boolean
  }) => Promise<unknown[]>
}

const direction = process.argv[2]

if (direction !== 'up' && direction !== 'down') {
  throw new Error('Specify migration direction: up or down')
}
const migrationDirection = direction as 'up' | 'down'

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not configured')
}

async function runMigrations(): Promise<void> {
  const client = await pool.connect()

  try {
    const migrations = await runner({
      dbClient: client,
      dir: 'migrations',
      direction: migrationDirection,
      migrationsTable: 'pgmigrations',
      migrationsSchema: 'public',
      schema: 'public',
      singleTransaction: true,
      checkOrder: true,
      verbose: true,
    })
    console.log(`${migrationDirection === 'up' ? 'Applied' : 'Reverted'} ${migrations.length} migration(s).`)
  } finally {
    client.release()
    await pool.end()
  }
}

runMigrations().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown migration error'
  console.error(`Migration ${direction} failed: ${message}`)
  process.exitCode = 1
})
