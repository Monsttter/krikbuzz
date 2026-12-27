export function parseHttpPort(value: string | undefined): number {
  if (value === undefined || value === '') return 4_000
  if (!/^\d+$/.test(value)) throw new Error('PORT must be an integer between 1 and 65535')
  const port = Number(value)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be an integer between 1 and 65535')
  return port
}

export function safeListenErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') return error.code
  return 'HTTP_SERVER_ERROR'
}
