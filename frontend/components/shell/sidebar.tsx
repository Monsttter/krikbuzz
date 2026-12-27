'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { LogIn, LogOut, Settings } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth/auth-provider'
import { useMatches } from '@/lib/hooks/use-matches'
import { cn } from '@/lib/utils'
import { UserAvatar } from '@/components/shared/user-avatar'
import { Logo } from './logo'
import { isActive, navItems } from './nav-items'

export function Sidebar() {
  const pathname = usePathname()
  const { data } = useMatches()
  const liveCount = data?.matches.filter((match) => match.status === 'LIVE').length ?? 0
  const { user, logout, loading, sessionUnavailable } = useAuth()

  return (
    <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-border bg-card/60 lg:flex">
      <div className="flex h-16 items-center px-5">
        <Logo />
      </div>

      <nav aria-label="Primary" className="flex flex-col gap-1 px-3 pt-4">
        <p className="px-3 pb-2 text-[11px] font-medium tracking-[0.14em] text-muted-foreground">EXPLORE</p>
        {navItems.map((item) => {
          const active = isActive(pathname, item.href)
          const Icon = item.icon
          const badgeCount = item.href === '/matches' ? liveCount : item.liveCount
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'group relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                active ? 'bg-elevated text-foreground' : 'text-muted-foreground hover:bg-elevated/60 hover:text-foreground',
              )}
            >
              {active && <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-primary" aria-hidden="true" />}
              <Icon className={cn('size-4', active ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground')} />
              {item.label}
              {badgeCount ? (
                <span
                  className="ml-auto flex items-center gap-1.5 rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-destructive tabular-nums"
                  aria-label={`${badgeCount} live`}
                >
                  <span className="size-1.5 rounded-full bg-destructive" aria-hidden="true" />
                  {badgeCount} LIVE
                </span>
              ) : null}
            </Link>
          )
        })}
      </nav>

      <div className="mt-auto border-t border-border p-3">
        <div className="flex items-center gap-3 rounded-lg p-2">
          <UserAvatar initials={user?.displayName.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase() ?? 'G'} seed={user?.id ?? 'guest'} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{user?.displayName ?? (loading ? 'Checking session…' : 'Guest')}</p>
            <p className="truncate text-xs text-muted-foreground">{user ? `${user.role === 'admin' ? 'Administrator · ' : ''}${user.email}` : sessionUnavailable ? 'Account service unavailable' : 'Browse matches without an account'}</p>
          </div>
        </div>
        <div className="mt-1 grid grid-cols-2 gap-2">
          {user ? <button
            type="button"
            onClick={() => toast.info('Profile settings are not available yet.')}
            className="flex items-center justify-center gap-2 rounded-lg border border-border py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
          >
            <Settings className="size-3.5" />
            Settings
          </button> : <Link href="/login" className="flex items-center justify-center gap-2 rounded-lg border border-border py-2 text-xs font-medium text-muted-foreground hover:bg-elevated hover:text-foreground"><LogIn className="size-3.5" />Sign in</Link>}
          {user ? <button
            type="button"
            onClick={() => void logout()}
            className="flex items-center justify-center gap-2 rounded-lg border border-border py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
          >
            <LogOut className="size-3.5" />
            Sign out
          </button> : <Link href="/signup" className="flex items-center justify-center gap-2 rounded-lg border border-border py-2 text-xs font-medium text-muted-foreground hover:bg-elevated hover:text-foreground">Create account</Link>}
        </div>
      </div>
    </aside>
  )
}
