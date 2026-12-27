export function assertDedicatedLocalTestUrl(value: string): URL {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('Integration database URL is invalid')
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!['127.0.0.1', 'localhost', '::1'].includes(hostname)) {
    throw new Error('Integration tests only allow a loopback database host')
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('Integration tests require PostgreSQL')
  }
  if (decodeURIComponent(parsed.pathname).replace(/^\//, '') !== 'krikbuzz_delivery_test') {
    throw new Error('Integration tests require the dedicated krikbuzz_delivery_test database')
  }
  return parsed
}
