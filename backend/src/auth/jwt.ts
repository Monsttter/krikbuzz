import jwt, { type JwtPayload } from 'jsonwebtoken'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface JwtConfig {
  secret: Buffer
  issuer: string
  audience: string
  lifetimeSeconds: number
}

export class JwtConfigurationError extends Error {
  constructor(message = 'Authentication is not configured') { super(message); this.name = 'JwtConfigurationError' }
}

export class InvalidAccessTokenError extends Error {
  constructor() { super('Access token is invalid'); this.name = 'InvalidAccessTokenError' }
}

function decodeSecret(encoded: string): Buffer | null {
  if (/^(?:[0-9a-fA-F]{2}){32,}$/.test(encoded)) return Buffer.from(encoded, 'hex')
  if (!/^[A-Za-z0-9_-]{43,}$/.test(encoded)) return null
  const bytes = Buffer.from(encoded, 'base64url')
  return bytes.toString('base64url') === encoded ? bytes : null
}

function boundedLifetime(value: string | undefined): number {
  if (value === undefined || value === '') return 86_400
  if (!/^\d+$/.test(value)) throw new JwtConfigurationError('JWT_ACCESS_TOKEN_TTL_SECONDS is invalid')
  const seconds = Number(value)
  if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 86_400) {
    throw new JwtConfigurationError('JWT_ACCESS_TOKEN_TTL_SECONDS must be between 60 and 86400')
  }
  return seconds
}

export function loadJwtConfig(env: NodeJS.ProcessEnv = process.env): JwtConfig {
  const encoded = env.JWT_SECRET
  if (!encoded) throw new JwtConfigurationError()
  const secret = decodeSecret(encoded)
  if (!secret || secret.length < 32 || new Set(secret).size < 16) {
    throw new JwtConfigurationError('JWT_SECRET must encode at least 32 bytes of high-entropy secret material')
  }
  const issuer = env.JWT_ISSUER ?? 'krikbuzz-api'
  const audience = env.JWT_AUDIENCE ?? 'krikbuzz-client'
  if (!issuer.trim() || !audience.trim() || issuer.length > 200 || audience.length > 200) {
    throw new JwtConfigurationError('JWT issuer or audience configuration is invalid')
  }
  return { secret, issuer, audience, lifetimeSeconds: boundedLifetime(env.JWT_ACCESS_TOKEN_TTL_SECONDS) }
}

export function issueAccessToken(userId: string, config: JwtConfig, nowSeconds = Math.floor(Date.now() / 1_000)): string {
  if (!UUID_PATTERN.test(userId)) throw new JwtConfigurationError('User identifier is invalid')
  return jwt.sign({ iat: nowSeconds }, config.secret, {
    algorithm: 'HS256',
    subject: userId,
    issuer: config.issuer,
    audience: config.audience,
    expiresIn: config.lifetimeSeconds,
    notBefore: 0,
    mutatePayload: false,
  })
}

export function verifyAccessToken(token: string, config: JwtConfig, nowSeconds = Math.floor(Date.now() / 1_000)): string {
  try {
    const payload = jwt.verify(token, config.secret, {
      algorithms: ['HS256'], issuer: config.issuer, audience: config.audience, clockTimestamp: nowSeconds,
    }) as JwtPayload
    if (typeof payload !== 'object' || typeof payload.sub !== 'string' || !UUID_PATTERN.test(payload.sub) ||
        payload.iss !== config.issuer || payload.aud !== config.audience || !Number.isInteger(payload.iat) || !Number.isInteger(payload.exp)) {
      throw new InvalidAccessTokenError()
    }
    return payload.sub
  } catch { throw new InvalidAccessTokenError() }
}

export function parseBearerHeader(header: string | undefined): string | null {
  if (!header || header.length > 8_300) return null
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(header)
  return match?.[1] ?? null
}
