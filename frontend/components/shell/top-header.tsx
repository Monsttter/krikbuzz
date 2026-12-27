'use client'

import Link from 'next/link'
import { Bell } from 'lucide-react'
import { useMatches } from '@/lib/hooks/use-matches'
import { cn } from '@/lib/utils'
import { GlobalSearch } from './global-search'
import { Logo } from './logo'
import { NotificationsMenu } from './notifications-menu'
import { AccountControl } from '@/components/auth/account-control'

export function TopHeader() {
  const { data } = useMatches({ refreshInterval: 10_000 })
  const liveCount = data?.matches.filter((match) => match.status === 'LIVE').length ?? 0

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/85 backdrop-blur-xl">
      <div className="flex h-14 items-center gap-2 px-4 md:h-16 md:gap-3 md:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <Logo className="lg:hidden" />
          <p className="hidden text-sm font-semibold tracking-[0.2em] lg:block">KRIKBUZZ LIVE</p>
          <Link
            href="/matches"
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 font-mono text-[11px] font-semibold tabular-nums',
              liveCount > 0
                ? 'border-destructive/30 bg-destructive/10 text-destructive'
                : 'border-border bg-card text-muted-foreground',
            )}
            aria-label={`${liveCount} live ${liveCount === 1 ? 'match' : 'matches'}`}
          >
            <span className="relative flex size-1.5" aria-hidden="true">
              {liveCount > 0 && (
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-destructive opacity-75 motion-reduce:hidden" />
              )}
              <span
                className={cn('relative inline-flex size-1.5 rounded-full', liveCount > 0 ? 'bg-destructive' : 'bg-muted-foreground')}
              />
            </span>
            {liveCount} LIVE
          </Link>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <GlobalSearch />
          <div className="lg:hidden"><AccountControl /></div>
          <NotificationsMenu>
            <Bell className="size-4" />
          </NotificationsMenu>
        </div>
      </div>
    </header>
  )
}
