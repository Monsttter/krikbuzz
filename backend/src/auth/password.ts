import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'

const COST_N = 32_768
const BLOCK_SIZE = 8
const PARALLELIZATION = 1
const KEY_BYTES = 64
const SALT_BYTES = 16
const MAX_MEMORY_BYTES = 64 * 1024 * 1024
const MAX_ACTIVE_HASHES = 2
const MAX_QUEUED_HASHES = 8

export class PasswordCapacityError extends Error {
  constructor() { super('Password service is at capacity'); this.name = 'PasswordCapacityError' }
}

class HashLimiter {
  private active = 0
  private readonly waiters: Array<() => void> = []

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_ACTIVE_HASHES) {
      if (this.waiters.length >= MAX_QUEUED_HASHES) throw new PasswordCapacityError()
      await new Promise<void>((resolve) => this.waiters.push(resolve))
    } else this.active += 1
    try { return await operation() }
    finally {
      const next = this.waiters.shift()
      if (next) next()
      else this.active -= 1
    }
  }
}

const limiter = new HashLimiter()

export function validatePassword(password: unknown): asserts password is string {
  if (typeof password !== 'string') throw new Error('Password must be a string')
  const length = Array.from(password).length
  const bytes = Buffer.byteLength(password, 'utf8')
  if (length < 12) throw new Error('Password must contain at least 12 characters')
  if (length > 128 || bytes > 1_024) throw new Error('Password exceeds the supported length')
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, KEY_BYTES, {
      N: COST_N, r: BLOCK_SIZE, p: PARALLELIZATION, maxmem: MAX_MEMORY_BYTES,
    }, (error, key) => error ? reject(error) : resolve(key))
  })
}

function encodeBase64Url(value: Buffer): string { return value.toString('base64url') }

export async function hashPassword(password: string): Promise<string> {
  validatePassword(password)
  return limiter.run(async () => {
    const salt = randomBytes(SALT_BYTES)
    const key = await derive(password, salt)
    return `$scrypt$N=${COST_N},r=${BLOCK_SIZE},p=${PARALLELIZATION}$${encodeBase64Url(salt)}$${encodeBase64Url(key)}`
  })
}

interface ParsedHash { salt: Buffer; key: Buffer }

function parseHash(encoded: string): ParsedHash | null {
  if (typeof encoded !== 'string' || encoded.length > 256) return null
  const match = /^\$scrypt\$N=32768,r=8,p=1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{86})$/.exec(encoded)
  if (!match) return null
  try {
    const salt = Buffer.from(match[1], 'base64url')
    const key = Buffer.from(match[2], 'base64url')
    if (salt.length !== SALT_BYTES || key.length !== KEY_BYTES || encodeBase64Url(salt) !== match[1] || encodeBase64Url(key) !== match[2]) return null
    return { salt, key }
  } catch { return null }
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  try { validatePassword(password) } catch { return false }
  const parsed = parseHash(encoded)
  if (!parsed) return false
  return limiter.run(async () => {
    try {
      const actual = await derive(password, parsed.salt)
      return timingSafeEqual(actual, parsed.key)
    } catch { return false }
  })
}

export const passwordHashParameters = {
  N: COST_N, r: BLOCK_SIZE, p: PARALLELIZATION, keyBytes: KEY_BYTES,
  saltBytes: SALT_BYTES, maxMemoryBytes: MAX_MEMORY_BYTES,
  maxConcurrent: MAX_ACTIVE_HASHES, maxQueued: MAX_QUEUED_HASHES,
} as const
