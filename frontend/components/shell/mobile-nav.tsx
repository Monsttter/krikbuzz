'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { motion } from 'framer-motion'
import { useMatches } from '@/lib/hooks/use-matches'
import { cn } from '@/lib/utils'
import { isActive, navItems } from './nav-items'

export function MobileNav() {
  const pathname = usePathname()
  const { data } = useMatches()
  const liveCount = data?.matches.filter((match) => match.status === 'LIVE').length ?? 0

  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden"
    >
      <ul className="grid grid-cols-5">
        {navItems.map((item) => {
          const active = isActive(pathname, item.href)
          const Icon = item.icon
          const badgeCount = item.href === '/matches' ? liveCount : item.liveCount
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors',
                  active ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="mobile-nav-indicator"
                    className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                )}
                <span className="relative">
                  <Icon className={cn('size-5', active && 'text-primary')} aria-hidden="true" />
                  {badgeCount ? (
                    <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 font-mono text-[9px] font-bold text-background">
                      {badgeCount}
                      <span className="sr-only"> live</span>
                    </span>
                  ) : null}
                </span>
                {item.shortLabel}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
