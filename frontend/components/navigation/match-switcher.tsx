'use client'

import { usePathname, useRouter } from 'next/navigation'
import { useMatches } from '@/lib/hooks/use-matches'

export function MatchSwitcher({
  currentId,
  fallbackSection = 'leaderboard',
}: {
  currentId?: string
  fallbackSection?: string
}) {
  const router = useRouter()
  const pathname = usePathname()
  const matches = [...(useMatches().data?.matches ?? [])].sort((a, b) => Number(b.status === 'LIVE') - Number(a.status === 'LIVE'))

  function go(id: string) {
    if (!id || id === currentId) return
    if (pathname.startsWith('/matches/')) {
      const rest = pathname.replace(/^\/matches\/[^/]+/, '')
      router.push(`/matches/${id}${rest}`)
      return
    }
    router.push(fallbackSection ? `/matches/${id}/${fallbackSection}` : `/matches/${id}`)
  }

  return (
    <div className="min-w-0">
      <label htmlFor="match-switcher" className="text-[11px] font-medium tracking-[0.14em] text-muted-foreground">
        MATCH
      </label>
      <select
        id="match-switcher"
        value={currentId ?? ''}
        onChange={(event) => go(event.target.value)}
        className="mt-1 w-full max-w-full truncate rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus-visible:border-primary"
      >
        {!currentId && <option value="">Choose a match</option>}
        {matches.map((match) => {
          const kind = match.dataKind === 'simulated' ? 'Simulated' : match.status === 'LIVE' ? 'Genuine live' : match.status === 'UPCOMING' ? 'Upcoming' : match.status.toLowerCase()
          return (
            <option key={match.id} value={match.id}>
              {match.teams[0].code} vs {match.teams[1].code} · {match.matchLabel} · {kind}
            </option>
          )
        })}
      </select>
    </div>
  )
}
