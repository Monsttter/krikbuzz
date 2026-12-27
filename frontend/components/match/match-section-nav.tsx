'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { MATCH_SECTIONS, matchHref } from '@/lib/match-route'
import { cn } from '@/lib/utils'

export function MatchSectionNav({ matchId }: { matchId: string }) {
  const pathname = usePathname()

  return (
    <nav aria-label="Match sections" className="scrollbar-none -mx-1 mt-3 flex gap-1 overflow-x-auto border-b border-border px-1">
      {MATCH_SECTIONS.map((section) => {
        const href = matchHref(matchId, section.segment)
        const active = section.segment ? pathname === href : pathname === `/matches/${matchId}`
        return (
          <Link
            key={section.id}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              '-mb-px shrink-0 border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors',
              active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {section.label}
          </Link>
        )
      })}
    </nav>
  )
}
