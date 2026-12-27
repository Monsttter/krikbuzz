'use client'

import Link from 'next/link'
import { MatchExperienceProvider } from '@/lib/hooks/match-experience'
import { useMatches } from '@/lib/hooks/use-matches'
import { useAuth } from '@/lib/auth/auth-provider'
import { MatchPredictionScreen } from '@/components/predictions/match-prediction-panel'
import { PredictionHistoryList } from '@/components/predictions/prediction-history-list'
import { PageHeading, Panel } from '@/components/shared/panel'

export default function PredictionsPage() {
  const matches = useMatches()
  const { user } = useAuth()
  const liveMatches = matches.data?.matches.filter((item) => item.status === 'LIVE') ?? []
  const selected = liveMatches.find((item) => item.id === matches.data?.currentMatchId) ?? liveMatches[0] ?? null
  const matchNames = new Map((matches.data?.matches ?? []).map((item) => [item.id, `${item.teams[0].name} vs ${item.teams[1].name}`]))

  return <div className="mx-auto flex max-w-6xl flex-col gap-6">
    <PageHeading title="Predictions" description="Live, server-authoritative next-over predictions and your verified history." />
    {matches.error && !matches.data && <Panel><p role="alert" className="p-5 text-sm text-destructive">Live prediction opportunities are temporarily unavailable. Please retry shortly.</p></Panel>}
    {matches.isLoading && !matches.data && <Panel><p className="p-5 text-sm text-muted-foreground">Finding the current live match…</p></Panel>}
    {selected ? <MatchExperienceProvider key={selected.id} matchKey={selected.id}><MatchPredictionScreen matchKey={selected.id} showHistory={false} /></MatchExperienceProvider> : !matches.isLoading && <Panel><p className="p-5 text-sm text-muted-foreground">There is no live match with an eligible prediction opportunity right now. Upcoming/sample fixtures are not prediction targets.</p></Panel>}
    {liveMatches.length > 1 && <Panel><p className="p-5 text-sm text-muted-foreground">Other live backend matches: {liveMatches.filter((item) => item.id !== selected?.id).map((item) => <Link key={item.id} className="ml-2 font-medium text-primary hover:underline" href={`/matches/${encodeURIComponent(item.id)}/predictions`}>{item.teams[0].shortName} vs {item.teams[1].shortName}</Link>)}</p></Panel>}
    <PredictionHistoryList userId={user?.id ?? null} matchNames={matchNames} />
  </div>
}
