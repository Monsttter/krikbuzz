import type { Request, Response } from 'express'
import { pool, assertDatabaseConfigured } from '../config/database'

export function getHealth(_request: Request, response: Response): void {
  response.status(200).json({ status: 'ok' })
}

export async function getDatabaseHealth(_request: Request, response: Response): Promise<void> {
  try {
    assertDatabaseConfigured()
    await pool.query('SELECT NOW()')
    response.status(200).json({ status: 'ok' })
  } catch {
    response.status(503).json({ status: 'error', message: 'Database unavailable' })
  }
}
