import Link from 'next/link'
import { ArrowRight, CalendarClock, MapPin, Radio, Trophy } from 'lucide-react'
import type { FixtureTeam, InningsScore, MatchSummary } from '@/lib/types'
import { cn } from '@/lib/utils'
import { LiveBadge } from '@/components/shared/live-badge'
import { SampleDataBadge } from '@/components/shared/sample-badge'
import { UpcomingSchedule, MatchDateTime } from './match-time'
import { TeamFlag } from './team-flag'

function StatusBadge({ match }: { match: MatchSummary }) {
  if (match.status === 'LIVE') return <LiveBadge />
  if (match.status === 'SAMPLE') return <SampleDataBadge />
  if (match.status === 'UPCOMING')
    return (
      <span className="inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-primary">
        UPCOMING
      </span>
    )
  if (match.status === 'POSTPONED' || match.status === 'ABANDONED') return <span className="rounded-full border border-border bg-elevated px-2 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">{match.status}</span>
  return (
    <span className="inline-flex items-center rounded-full border border-border bg-elevated px-2 py-0.5 text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">
      RESULT
    </span>
  )
}

function TeamRow({
  team,
  scores,
  match,
  featured,
}: {
  team: FixtureTeam
  scores: InningsScore[]
  match: MatchSummary
  featured?: boolean
}) {
  const lastIndex = match.scores.length - 1
  const currentInnings = match.scores[lastIndex]
  const isBatting = match.status === 'LIVE' && !currentInnings?.isComplete && currentInnings?.teamCode === team.code
  const lost = match.status === 'COMPLETED' && match.winnerCode && match.winnerCode !== team.code

  return (
    <div className="flex items-center gap-3">
      <TeamFlag team={team} size={featured ? 'lg' : 'md'} />
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className={cn('truncate font-medium', featured ? 'text-lg' : 'text-sm', lost && 'text-muted-foreground')}>
          {team.name}
        </span>
        {isBatting && <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label="Batting" />}
      </div>
      {scores.length > 0 ? (
        <span className={cn('flex items-baseline gap-1.5 font-mono tabular-nums', lost && 'text-muted-foreground')}>
          {scores.map((score, i) => (
            <span key={i} className="flex items-baseline gap-1">
              {i > 0 && <span className="text-muted-foreground">&amp;</span>}
              <span className={cn('font-semibold', featured ? 'text-2xl' : 'text-base', isBatting && i === scores.length - 1 && 'text-primary')}>
                {score.runs}
                {score.wickets < 10 && `/${score.wickets}`}
              </span>
            </span>
          ))}
          <span className="text-xs text-muted-foreground">({scores[scores.length - 1].overs})</span>
        </span>
      ) : (
        <span className="font-mono text-xs text-muted-foreground">Yet to bat</span>
      )}
    </div>
  )
}

export function MatchCard({ match, featured = false }: { match: MatchSummary; featured?: boolean }) {
  const href = `/matches/${match.id}`
  const ctaLabel =
    match.status === 'LIVE'
      ? 'View Match Centre'
      : match.status === 'SAMPLE'
        ? 'View sample'
        : match.status === 'COMPLETED'
          ? 'View scorecard'
          : 'Match preview'
  const ctaHref = match.status === 'COMPLETED' ? `${href}/scorecard` : href

  return (
    <article
      className={cn(
        'group relative flex flex-col rounded-2xl border bg-card transition-colors',
        match.status === 'LIVE' ? 'border-border hover:border-primary/40' : 'border-border hover:border-muted-foreground/40',
        featured && 'border-primary/30 hover:border-primary/60',
      )}
      aria-labelledby={`match-${match.id}-title`}
    >
      <header className="flex items-start justify-between gap-3 px-5 pt-5">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="truncate text-[11px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
            {match.competition}
          </p>
          <h3 id={`match-${match.id}-title`} className="text-sm font-semibold">
            <Link href={ctaHref} className="after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none">
              <span className="sr-only">
                {match.teams[0].name} vs {match.teams[1].name},{' '}
              </span>
              {match.matchLabel} · {match.format}
            </Link>
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {match.isSample && match.status !== 'SAMPLE' && (
            <span className="rounded-md border border-dashed border-border px-1.5 py-0.5 text-[10px] font-medium tracking-wider text-muted-foreground">
              SAMPLE
            </span>
          )}
          {match.dataKind === 'simulated' && (
            <span className="flex items-center gap-1 rounded-md bg-primary px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-primary-foreground">
              <Radio className="size-3" aria-hidden="true" />
              SIMULATED
            </span>
          )}
          <StatusBadge match={match} />
        </div>
      </header>

      <div className={cn('flex flex-col px-5', featured ? 'gap-4 py-6' : 'gap-3 py-5')}>
        {match.teams.map((team) => (
          <TeamRow
            key={team.code}
            team={team}
            match={match}
            featured={featured}
            scores={match.scores.filter((s) => s.teamCode === team.code)}
          />
        ))}
      </div>

      <div className="mx-5 flex min-h-10 items-center gap-2 rounded-lg bg-background/60 px-3 py-2 text-sm">
        {(match.status === 'LIVE' || match.status === 'SAMPLE') && match.situation && (
          <p className="text-pretty text-foreground">{match.situation}</p>
        )}
        {match.status === 'COMPLETED' && (
          <p className="flex items-center gap-2 text-pretty">
            <Trophy className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            {match.result}
          </p>
        )}
        {match.status === 'UPCOMING' && (match.startsAt ? <UpcomingSchedule iso={match.startsAt} /> : <span className="text-muted-foreground">Start time unavailable</span>)}
      </div>

      <footer className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 pb-5 pt-4 text-xs text-muted-foreground">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-1.5 truncate">
            <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
            {match.venue}, {match.city}
          </span>
          <span className="flex items-center gap-1.5">
            <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />
            <MatchDateTime iso={match.startsAt} />
          </span>
        </div>
        <span
          className={cn(
            'flex items-center gap-1.5 text-sm font-medium transition-colors',
            match.status === 'LIVE' ? 'text-primary' : 'text-foreground group-hover:text-primary',
          )}
          aria-hidden="true"
        >
          {ctaLabel}
          <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
        </span>
      </footer>
    </article>
  )
}
