'use client'

import { LeaderboardTable } from '@/components/leaderboard/leaderboard-table'
import { PageHeading } from '@/components/shared/panel'
import { useMatchExperience } from '@/lib/hooks/match-experience'

export function MatchLeaderboard({ matchKey }: { matchKey: string }) {
  const { match } = useMatchExperience()
  return <div className="mx-auto flex max-w-5xl flex-col gap-6">
    <PageHeading title="Match leaderboard" description={match ? `${match.teams[0].name} vs ${match.teams[1].name} · verified settled prediction points.` : 'Verified settled prediction points for this match.'} />
    {match?.dataKind === 'simulated' && <p className="w-fit rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-semibold text-primary">SIMULATED MATCH</p>}
    <LeaderboardTable matchKey={matchKey} match={match} />
  </div>
}
