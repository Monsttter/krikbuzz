'use client'

import Link from 'next/link'
import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { useMatchExperience } from '@/lib/hooks/match-experience'
import { toMatchSummary } from '@/lib/api/mapping'
import { useMatches, useSimulatorStatus } from '@/lib/hooks/use-matches'
import { MatchContextBar } from './match-context-bar'
import { MatchSectionNav } from './match-section-nav'

export function MatchRouteFrame({ children }: { children: ReactNode }) {
  const { match, error, feedState, stale, refresh } = useMatchExperience()
  const { data: simulator } = useSimulatorStatus(5_000)
  const { data: listing, mutate: mutateListing } = useMatches()
  const currentListedStatus = listing?.matches.find((item) => item.id === simulator?.currentMatchId)?.status
  useEffect(() => {
    if (!listing || !simulator?.currentMatchId) return
    const expectedStatus = simulator.matchStatus === 'live' ? 'LIVE'
      : simulator.matchStatus === 'scheduled' ? 'UPCOMING'
        : simulator.matchStatus === 'completed' ? 'COMPLETED'
          : simulator.matchStatus === 'postponed' ? 'POSTPONED' : simulator.matchStatus === 'abandoned' ? 'ABANDONED' : null
    if (listing.currentMatchId !== simulator.currentMatchId || (expectedStatus !== null && currentListedStatus !== expectedStatus)) {
      void mutateListing().catch(() => undefined)
    }
  }, [listing?.currentMatchId, simulator?.currentMatchId, simulator?.matchStatus, currentListedStatus, mutateListing])
  if (!match) return <section className="mx-auto max-w-2xl rounded-2xl border border-border bg-card p-8 text-center" role="status">
    <h1 className="text-lg font-semibold">{error ? 'Match unavailable' : 'Loading match…'}</h1>
    <p className="mt-2 text-sm text-muted-foreground">{error ?? 'Fetching the latest match snapshot from the backend.'}</p>
    {error && <button type="button" onClick={() => void refresh()} className="mt-4 rounded-lg border border-border px-4 py-2 text-sm">Retry</button>}
  </section>
  const summary = toMatchSummary(match)
  const current = simulator?.currentMatchId
  const currentSummary = current ? listing?.matches.find((item) => item.id === current) : undefined
  return <div className="mx-auto flex max-w-7xl flex-col gap-4 md:gap-5">
    <div className="flex flex-col">
      <Link href="/matches" className="mb-3 w-fit rounded-md text-sm text-muted-foreground hover:text-foreground">← All matches</Link>
      <MatchContextBar match={summary} />
      <MatchSectionNav matchId={match.id} />
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
        <span className="rounded-full border border-border px-2 py-1">{match.dataKind === 'simulated' ? 'Simulated data' : 'Genuine data'}</span>
        <span className="rounded-full border border-border px-2 py-1">
          {feedState === 'live' ? 'Feed connected' : feedState === 'connecting' ? 'Connecting…' : feedState === 'reconnecting' ? 'Reconnecting…' : feedState === 'offline' ? 'Offline' : feedState === 'completed' ? 'Match completed' : 'Feed disconnected'}
        </span>
        {stale && <span className="text-amber-400">Showing last known score · refresh pending</span>}
        {match.status === 'live' && simulator?.currentMatchId === match.id && simulator.serviceStatus !== 'running' && <span>Simulator {simulator.serviceStatus.replaceAll('_', ' ')}</span>}
        {currentSummary && currentSummary.id !== match.id && <Link className="font-medium text-primary hover:underline" href={`/matches/${currentSummary.id}`}>Open current simulator match: {currentSummary.teams[0].code} vs {currentSummary.teams[1].code}</Link>}
      </div>
    </div>
    {children}
  </div>
}
