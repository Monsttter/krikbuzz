import { createPrivateKey, sign } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export interface GoogleAccessTokenProvider {
  getAccessToken(signal: AbortSignal): Promise<string | null>
}

type TokenFetch = typeof fetch
interface ServiceAccountCredentials { type: 'service_account'; client_email: string; private_key: string; token_uri: string }
interface CachedToken { value: string; expiresAt: number }

function isCredentials(value: unknown): value is ServiceAccountCredentials {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return record.type === 'service_account' && typeof record.client_email === 'string' &&
    typeof record.private_key === 'string' && typeof record.token_uri === 'string'
}

function base64url(value: string): string { return Buffer.from(value).toString('base64url') }

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) return Promise.resolve(null)
  return new Promise((resolve) => {
    const onAbort = () => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then((value) => { signal.removeEventListener('abort', onAbort); resolve(value) }, () => { signal.removeEventListener('abort', onAbort); resolve(null) })
  })
}

/** Uses a service-account ADC JSON file and caches OAuth tokens in process memory. */
export class GoogleServiceAccountAccessTokenProvider implements GoogleAccessTokenProvider {
  private cached: CachedToken | null = null
  private refreshing: Promise<CachedToken | null> | null = null

  constructor(private readonly credentialsPath: string, private readonly fetchImpl: TokenFetch = fetch) {}

  async getAccessToken(signal: AbortSignal): Promise<string | null> {
    if (signal.aborted) return null
    if (this.cached && this.cached.expiresAt - Date.now() > 60_000) return this.cached.value
    if (!this.refreshing) {
      this.refreshing = this.refreshToken().finally(() => { this.refreshing = null })
    }
    const token = await abortable(this.refreshing, signal)
    if (!token) return null
    this.cached = token
    return token.value
  }

  private async refreshToken(): Promise<CachedToken | null> {
    let raw: unknown
    try { raw = JSON.parse(await readFile(this.credentialsPath, 'utf8')) as unknown }
    catch { return null }
    if (!isCredentials(raw) || !raw.client_email.includes('@') ||
        !raw.private_key.includes('-----BEGIN PRIVATE KEY-----') || raw.token_uri !== 'https://oauth2.googleapis.com/token') return null

    const issuedAt = Math.floor(Date.now() / 1_000)
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
    const claims = base64url(JSON.stringify({
      iss: raw.client_email,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      aud: raw.token_uri,
      iat: issuedAt,
      exp: issuedAt + 3_600,
    }))
    let assertion: string
    try {
      const unsigned = `${header}.${claims}`
      const signature = sign('RSA-SHA256', Buffer.from(unsigned), createPrivateKey(raw.private_key)).toString('base64url')
      assertion = `${unsigned}.${signature}`
    } catch { return null }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3_000)
    try {
      const response = await this.fetchImpl(raw.token_uri, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion,
        }),
        signal: controller.signal,
      })
      if (!response.ok) return null
      const length = response.headers.get('content-length')
      if (length && Number(length) > 8_192) return null
      const payload = await response.json() as { access_token?: unknown; expires_in?: unknown }
      if (typeof payload.access_token !== 'string' || !payload.access_token ||
          typeof payload.expires_in !== 'number' || !Number.isFinite(payload.expires_in) || payload.expires_in < 60) return null
      return { value: payload.access_token, expiresAt: Date.now() + payload.expires_in * 1_000 }
    } catch { return null }
    finally { clearTimeout(timer) }
  }
}
