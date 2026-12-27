'use client'

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, RotateCw, Search, SearchX, X } from 'lucide-react'
import { useMatches } from '@/lib/hooks/use-matches'
import { applyBallToSummary, orderMatchSummaries } from '@/lib/api/mapping'
import { matchListPresentation, rememberRealtimeMatchSummary } from '@/lib/realtime/match-listing-state'
import { subscribeMatchFeed } from '@/lib/realtime/match-feed'
import type { MatchFilter, MatchStatus, MatchSummary } from '@/lib/types'
import { cn } from '@/lib/utils'
import { PageHeading } from '@/components/shared/panel'
import { MatchCard } from './match-card'

const FILTERS: { value: MatchFilter; label: string }[] = [
  { value: 'ALL', label: 'All Matches' },
  { value: 'LIVE', label: 'Live' },
  { value: 'UPCOMING', label: 'Upcoming' },
  { value: 'COMPLETED', label: 'Completed' },
]

const SECTIONS: { status: MatchStatus; title: string; description: string }[] = [
  { status: 'LIVE', title: 'Live now', description: 'Ball-by-ball action in progress' },
  { status: 'POSTPONED', title: 'Postponed', description: 'Matches awaiting a revised schedule' },
  { status: 'ABANDONED', title: 'Abandoned', description: 'Matches that will not continue' },
  { status: 'UPCOMING', title: 'Upcoming', description: 'Scheduled fixtures, in your local time' },
  { status: 'COMPLETED', title: 'Recent results', description: 'Final scores and scorecards' },
]

function matchesQuery(match: MatchSummary, query: string) {
  if (!query) return true
  const haystack = [match.competition, match.matchLabel, match.format, match.city, ...match.teams.flatMap((t) => [t.name, t.code])]
    .join(' ')
    .toLowerCase()
  return haystack.includes(query)
}

export function MatchesView() {
  const { data, error, isLoading, mutate, isValidating } = useMatches()
  const [filter, setFilter] = useState<MatchFilter>('ALL')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())
  const revalidate = useCallback(() => { void mutate().catch(() => undefined) }, [mutate])

  const matches = data?.matches
  const liveKeys = (matches ?? []).filter((match) => match.status === 'LIVE').map((match) => match.id).sort().join('|')
  useEffect(() => {
    if (!data) return
    const subscriptions = (liveKeys ? liveKeys.split('|') : []).flatMap((key) => {
      const initial = data.matches.find((match) => match.id === key)
      if (!initial) return []
      return [subscribeMatchFeed(key, initial.lastSequence ?? 0, (event) => {
        if (event.type !== 'ball') return
        const before = data.matches.find((match) => match.id === key)?.scores.find((innings) => innings.number === event.ball.inningsNumber)
        const score = event.ball.scoreAfterDelivery
        const inningsBoundary = Boolean(before && score && (
          score.wickets >= 10 ||
          (before.targetRuns != null && score.runs >= before.targetRuns) ||
          (before.oversLimit != null && score.legalBalls >= before.oversLimit * 6)
        ))
        let needsRefresh = false
        void mutate((current) => {
          if (!current) return current
          const currentMatch = current.matches.find((match) => match.id === key)
          if (!currentMatch) { needsRefresh = true; return current }
          if (currentMatch.status !== 'LIVE' || (currentMatch.lastSequence ?? 0) >= event.sequence) return current
          const updated = applyBallToSummary(currentMatch, event.ball)
          if (!updated || event.sequence !== (currentMatch.lastSequence ?? 0) + 1) {
            needsRefresh = true
            return current
          }
          rememberRealtimeMatchSummary(updated)
          return { ...current, matches: current.matches.map((match) => match.id === key ? updated : match) }
        }, { revalidate: false }).then(() => {
          if (inningsBoundary || needsRefresh) revalidate()
        }).catch(() => undefined)
      })]
    })
    return () => subscriptions.forEach((unsubscribe) => unsubscribe())
  }, [liveKeys, data?.currentMatchId, mutate, revalidate])

  const presentation = matchListPresentation(data !== undefined, isLoading, error !== undefined)
  const counts = useMemo(() => {
    const base: Record<MatchFilter, number> = { ALL: 0, LIVE: 0, UPCOMING: 0, COMPLETED: 0 }
    for (const m of matches ?? []) {
      if (!matchesQuery(m, deferredQuery)) continue
      base.ALL++
      if (m.status === 'LIVE' || m.status === 'UPCOMING' || m.status === 'COMPLETED') base[m.status]++
    }
    return base
  }, [matches, deferredQuery])

  const sections = useMemo(
    () =>
      SECTIONS.filter((s) => filter === 'ALL' || filter === s.status).map((section) => ({
        ...section,
        matches: orderMatchSummaries(
          section.status,
          (matches ?? []).filter((m) => m.status === section.status && matchesQuery(m, deferredQuery)),
          data?.currentMatchId,
        ),
      })),
    [matches, filter, deferredQuery, data?.currentMatchId],
  )

  const visibleCount = sections.reduce((n, s) => n + s.matches.length, 0)

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 md:gap-8">
      <PageHeading title="Matches" description="Live scores, upcoming fixtures and recent results from around the cricket world." />

      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div role="tablist" aria-label="Filter matches" className="flex gap-1 overflow-x-auto rounded-xl border border-border bg-card p-1">
          {FILTERS.map((f) => {
            const active = filter === f.value
            return (
              <button
                key={f.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(f.value)}
                className={cn(
                  'flex shrink-0 items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
                  active ? 'bg-elevated text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {f.value === 'LIVE' && <span className="size-1.5 rounded-full bg-destructive" aria-hidden="true" />}
                {f.label}
                <span
                  className={cn(
                    'rounded-md px-1.5 font-mono text-[11px] tabular-nums',
                    active ? 'bg-primary text-primary-foreground' : 'bg-background text-muted-foreground',
                  )}
                >
                  {data ? counts[f.value] : '–'}
                </span>
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 focus-within:border-primary/50 md:w-80">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <label htmlFor="match-search" className="sr-only">
            Search by team or competition
          </label>
          <input
            id="match-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search team or competition"
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-elevated hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {presentation.showInitialSkeleton && <MatchesSkeleton />}

      {presentation.showInitialError && error && (
        <StatePanel
          icon={<AlertTriangle className="size-5 text-destructive" aria-hidden="true" />}
          title="Couldn’t load matches"
          description="The fixtures service didn’t respond. Check your connection and try again."
          action={
            <button
              type="button"
              onClick={() => mutate()}
              disabled={isValidating}
              className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-opacity disabled:opacity-60"
            >
              <RotateCw className={cn('size-4', isValidating && 'animate-spin')} aria-hidden="true" />
              Retry
            </button>
          }
        />
      )}

      {presentation.showStaleNotice && error && <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground" role="status">Could not refresh matches. Showing the last verified scores while reconnecting.</p>}

      {data && visibleCount === 0 && (
        <StatePanel
          icon={<SearchX className="size-5 text-muted-foreground" aria-hidden="true" />}
          title="No matches found"
          description={
            deferredQuery
              ? `Nothing matches “${query.trim()}” in this view. Try another team or competition.`
              : 'There are no matches in this category right now.'
          }
          action={
            <button
              type="button"
              onClick={() => {
                setQuery('')
                setFilter('ALL')
              }}
              className="rounded-lg border border-border px-4 py-2 text-sm font-medium hover:bg-elevated"
            >
              Reset filters
            </button>
          }
        />
      )}

      {data &&
        sections.map(
          (section) =>
            section.matches.length > 0 && (
              <section key={section.status} aria-labelledby={`section-${section.status}`} className="flex flex-col gap-4">
                <div className="flex items-end justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <h2 id={`section-${section.status}`} className="flex items-center gap-2 text-lg font-semibold">
                      {section.status === 'LIVE' && (
                        <span className="relative flex size-2">
                          <span className="absolute inline-flex size-full animate-ping rounded-full bg-destructive opacity-75 motion-reduce:hidden" />
                          <span className="relative inline-flex size-2 rounded-full bg-destructive" />
                        </span>
                      )}
                      {section.title}
                    </h2>
                    <p className="text-sm text-muted-foreground">{section.description}</p>
                  </div>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {section.matches.length} {section.matches.length === 1 ? 'match' : 'matches'}
                  </span>
                </div>
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {section.matches.map((match) => (
                    <div key={match.id} className={cn('flex', data?.currentMatchId === match.id && 'md:col-span-2 xl:col-span-2')}>
                      <div className="flex w-full flex-col [&>article]:flex-1">
                        <MatchCard match={match} featured={data?.currentMatchId === match.id} />
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ),
        )}

      {data && (
        <p className="text-center text-xs text-muted-foreground">
          Match scores and status come from the backend. Simulated records are labeled separately from genuine data.
        </p>
      )}
    </div>
  )
}

function StatePanel({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode
  title: string
  description: string
  action?: React.ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-card/50 px-6 py-14 text-center" role="status">
      <span className="flex size-11 items-center justify-center rounded-xl bg-elevated">{icon}</span>
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="max-w-sm text-sm leading-relaxed text-muted-foreground text-pretty">{description}</p>
      {action && <div className="pt-2">{action}</div>}
    </div>
  )
}

function MatchesSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading matches">
      <div className="h-6 w-40 animate-pulse rounded-md bg-elevated" />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className={cn('flex h-64 flex-col gap-4 rounded-2xl border border-border bg-card p-5', i === 0 && 'md:col-span-2')}>
            <div className="h-3 w-1/2 animate-pulse rounded bg-elevated" />
            <div className="mt-2 flex items-center gap-3">
              <div className="h-6 w-8 animate-pulse rounded-lg bg-elevated" />
              <div className="h-4 flex-1 animate-pulse rounded bg-elevated" />
            </div>
            <div className="flex items-center gap-3">
              <div className="h-6 w-8 animate-pulse rounded-lg bg-elevated" />
              <div className="h-4 flex-1 animate-pulse rounded bg-elevated" />
            </div>
            <div className="mt-auto h-10 animate-pulse rounded-lg bg-elevated/60" />
          </div>
        ))}
      </div>
    </div>
  )
}
