'use client'

import Link from 'next/link'
import { useAuth } from '@/lib/auth/auth-provider'

export function AccountControl() {
  const { user, loading, sessionUnavailable, logout } = useAuth()
  if (loading) return <span className="hidden text-xs text-muted-foreground sm:inline">Checking account…</span>
  if (!user && sessionUnavailable) return <span role="status" className="max-w-32 truncate text-xs text-muted-foreground" title="The account service could not be reached">Account unavailable</span>
  if (!user) return <Link href="/login" className="rounded-lg border border-border px-2.5 py-2 text-xs font-medium hover:bg-elevated">Sign in</Link>
  return <button type="button" onClick={() => void logout()} className="max-w-28 truncate rounded-lg border border-border px-2.5 py-2 text-xs font-medium hover:bg-elevated" title={`Sign out ${user.role === 'admin' ? 'administrator ' : ''}${user.displayName}`}>Sign out</button>
}
