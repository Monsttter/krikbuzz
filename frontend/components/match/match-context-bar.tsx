import type { InningsScore, MatchSummary } from '@/lib/types'
import { LiveBadge } from '@/components/shared/live-badge'
import { SampleDataBadge } from '@/components/shared/sample-badge'
import { TeamFlag } from '@/components/matches/team-flag'
import { MatchSwitcher } from '@/components/navigation/match-switcher'
import { Radio } from 'lucide-react'

function formatInnings(scores: InningsScore[]) {
  return scores.map((score) => `${score.runs}${score.wickets < 10 ? `/${score.wickets}` : ''}`).join(' & ')
}

function scoreLine(match: MatchSummary) {
  if (match.scores.length === 0) return 'Yet to bat'
  return match.teams
    .map((team) => {
      const innings = match.scores.filter((score) => score.teamCode === team.code)
      if (innings.length === 0) return null
      return `${team.code} ${formatInnings(innings)}`
    })
    .filter(Boolean)
    .join(' · ')
}

export function MatchContextBar({ match }: { match: MatchSummary }) {
  const [home, away] = match.teams
  const live = match.status === 'LIVE'

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <div className="hidden shrink-0 items-center gap-2 sm:flex">
            <TeamFlag team={home} />
            <TeamFlag team={away} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold tracking-tight md:text-lg">
              {home.name} vs {away.name}
            </h1>
            <p className="truncate text-xs text-muted-foreground">
              {[match.competition, match.matchLabel, match.city].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-start gap-1.5 sm:items-end">
          <div className="flex flex-wrap items-center gap-1.5">
            {live && <LiveBadge />}
            {match.dataKind === 'simulated' && (
              <span className="flex items-center gap-1 rounded-md bg-primary px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-primary-foreground">
                <Radio className="size-3" aria-hidden="true" />
                SIMULATED
              </span>
            )}
            {match.isSample && <SampleDataBadge />}
            {match.status === 'UPCOMING' && (
              <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-primary">
                UPCOMING
              </span>
            )}
            {match.status === 'COMPLETED' && (
              <span className="rounded-full border border-border bg-elevated px-2 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">
                RESULT
              </span>
            )}
          </div>
          <p className="font-mono text-sm font-semibold tabular-nums">{scoreLine(match)}</p>
        </div>
      </div>
      <MatchSwitcher currentId={match.id} />
    </div>
  )
}
