'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useMatchExperience } from '@/lib/hooks/match-experience'
import { ApiError, apiRequest, isCommentaryPage, isScorecardResponse, isStatsDto } from '@/lib/api/client'
import type { CommentaryDto, InningsDto, MatchBallDto, ScorecardResponse, StatsDto } from '@/lib/api/types'
import { oversFromLegalBalls } from '@/lib/api/mapping'
import { Panel, PanelHeader } from '@/components/shared/panel'
import { subscribeMatchFeed } from '@/lib/realtime/match-feed'
import { commentaryCursor, commentaryPositionLabel, mergeCommentaryItems } from '@/lib/realtime/commentary-state'

function ballLabel(ball: MatchBallDto): string {
  if (ball.wicketType) return `Wicket (${ball.wicketType.replaceAll('_', ' ')})`
  if (ball.extraType) return `${ball.extraRuns} ${ball.extraType.replaceAll('_', ' ')}`
  return `${ball.batterRuns} run${ball.batterRuns === 1 ? '' : 's'}`
}

function InningsSummary({ innings, title }: { innings: InningsDto; title: string }) {
  const unknown = <span title="Breakdown not recorded">Unknown</span>
  const extrasKnown = [innings.extras.wides, innings.extras.noBalls, innings.extras.byes, innings.extras.legByes].every((value) => value !== null)
  const extras = extrasKnown ? innings.extras.wides! + innings.extras.noBalls! + innings.extras.byes! + innings.extras.legByes! : null
  return <Panel>
    <PanelHeader title={title} eyebrow={`INNINGS ${innings.number} · ${innings.overs} OVERS`} action={<span className="font-mono text-lg font-semibold">{innings.runs}/{innings.wickets}</span>} />
    <dl className="grid grid-cols-2 gap-3 p-5 text-sm sm:grid-cols-4">
      <div><dt className="text-xs text-muted-foreground">Legal balls</dt><dd className="font-mono">{innings.legalBalls}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Target</dt><dd className="font-mono">{innings.targetRuns ?? '—'}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Extras</dt><dd className="font-mono">{extras ?? unknown}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Innings</dt><dd>{innings.isComplete ? 'Complete' : 'In progress'}</dd></div>
    </dl>
    {!extrasKnown && <p className="px-5 pb-4 text-xs text-muted-foreground">Some extras breakdown values are unknown; they are not treated as zero.</p>}
  </Panel>
}

export function BackendMatchOverview() {
  const { match, balls } = useMatchExperience()
  if (!match) return null
  const innings = match.innings.find((item) => item.number === match.activeInningsNumber) ?? match.innings.at(-1)
  const battingTeam = innings ? match.teams.find((team) => team.code === innings.battingTeamCode) : null
  const first = match.innings.find((item) => item.number === 1)
  const maxBalls = innings?.oversLimit ?? match.totalOvers
  const remaining = innings && maxBalls !== null ? Math.max(0, maxBalls * 6 - innings.legalBalls) : null
  const need = innings?.targetRuns === null || !innings ? null : innings.targetRuns - innings.runs
  const currentRate = innings && innings.legalBalls > 0 ? innings.runs * 6 / innings.legalBalls : null
  const requiredRate = need !== null && remaining !== null && remaining > 0 ? Math.max(0, need) * 6 / remaining : null
  return <div className="grid gap-4 md:gap-6 xl:grid-cols-12">
    <div className="flex min-w-0 flex-col gap-4 xl:col-span-8">
      {innings && <Panel>
        <PanelHeader title={battingTeam?.name ?? innings.battingTeamCode} eyebrow={`${match.competition} · ${match.matchLabel ?? match.format}`} action={<span className="rounded-full border border-border px-2 py-1 text-xs">{match.status.toUpperCase()}</span>} />
        <div className="p-5 md:p-7">
          <p className="font-mono text-5xl font-semibold tabular-nums md:text-7xl">{innings.runs}/{innings.wickets}<span className="ml-3 text-lg font-normal text-muted-foreground">({oversFromLegalBalls(innings.legalBalls)} overs)</span></p>
          <p className="mt-3 text-sm text-muted-foreground">{innings.battingTeamCode} batting · {match.teams.find((team) => team.code === innings.bowlingTeamCode)?.name ?? innings.bowlingTeamCode} bowling</p>
          {need !== null && match.status === 'live' && <p className="mt-5 text-base">{need <= 0 ? 'Target reached' : `${battingTeam?.name ?? innings.battingTeamCode} need ${need} runs${remaining === null ? '' : ` from ${remaining} balls`}`}</p>}
          {match.result && <p className="mt-4 text-sm font-medium text-primary">{match.result}</p>}
          <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Current RR" value={currentRate === null ? '—' : currentRate.toFixed(2)} />
            <Stat label="Required RR" value={requiredRate === null ? '—' : requiredRate.toFixed(2)} />
            <Stat label="Target" value={innings.targetRuns === null ? '—' : String(innings.targetRuns)} />
            <Stat label="Balls left" value={remaining === null ? '—' : String(remaining)} />
          </dl>
        </div>
      </Panel>}
      {first && <InningsSummary innings={first} title={`${match.teams.find((team) => team.code === first.battingTeamCode)?.name ?? first.battingTeamCode} innings`} />}
      <Panel>
        <PanelHeader title="Recent deliveries" eyebrow="PERSISTED BALL EVENTS" />
        {balls.length === 0 ? <p className="p-5 text-sm text-muted-foreground">No delivery history is stored for this match.</p> : <ol className="divide-y divide-border px-5">
          {balls.slice(-12).reverse().map((ball) => <li key={ball.sequence} className="flex items-center justify-between gap-4 py-3 text-sm">
            <span className="text-muted-foreground">{ball.bowler?.name ?? 'Bowler unavailable'} to {ball.batter?.name ?? 'Batter unavailable'} · over {ball.overNumber}</span>
            <span className="font-mono font-semibold">{ballLabel(ball)} <span className="text-xs font-normal text-muted-foreground">#{ball.sequence}</span></span>
          </li>)}
        </ol>}
      </Panel>
      <BackendCommentary />
    </div>
    <aside className="flex flex-col gap-4 xl:col-span-4">
      <Panel><PanelHeader title="Match details" /><dl className="space-y-3 p-5 text-sm">
        <div><dt className="text-xs text-muted-foreground">Format</dt><dd>{match.format}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Venue</dt><dd>{[match.venue, match.city].filter(Boolean).join(', ') || 'Unavailable'}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Start time</dt><dd>{match.startsAt ? new Date(match.startsAt).toLocaleString() : 'Not recorded'}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Toss</dt><dd>{match.tossSummary ?? 'Not recorded'}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Data source</dt><dd>{match.dataKind === 'simulated' ? 'Simulated match data' : 'Genuine match data'}</dd></div>
      </dl></Panel>
      <Link href={`/matches/${match.id}/scorecard`} className="rounded-xl border border-border bg-card p-4 text-sm font-medium hover:border-primary/50">Open innings aggregates →</Link>
    </aside>
  </div>
}

function Stat({ label, value }: { label: string; value: string }) { return <div className="rounded-lg bg-elevated/60 p-3"><dt className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</dt><dd className="mt-1 font-mono text-lg font-semibold">{value}</dd></div> }

export function BackendScorecard() {
  const { match } = useMatchExperience()
  const [scorecard, setScorecard] = useState<ScorecardResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!match) return
    const controller = new AbortController(); setScorecard(null); setError(null)
    void apiRequest<unknown>(`/api/matches/${encodeURIComponent(match.id)}/scorecard`, controller.signal)
      .then((result) => { if (!isScorecardResponse(result) || result.matchId !== match.id) throw new ApiError('The backend returned an invalid scorecard.', 502); setScorecard(result) })
      .catch((cause) => { if (!(cause instanceof DOMException && cause.name === 'AbortError')) setError(cause instanceof Error ? cause.message : 'Scorecard unavailable.') })
    return () => controller.abort()
  }, [match?.id])
  if (!match) return null
  // The detail endpoint is fetched once for its detail-availability metadata. Its
  // aggregates are overlaid with the shared live match snapshot on every render.
  const inningsRows = match.innings.map((current) => ({
    ...current,
    detailAvailable: scorecard?.innings.find((row) => row.number === current.number)?.detailAvailable ?? false,
  }))
  return <div className="flex flex-col gap-4">{error && <p role="alert" className="text-sm text-destructive">{error}</p>}{inningsRows.length ? inningsRows.map((innings) => <InningsSummary key={innings.number} innings={innings} title={`${match.teams.find((team) => team.code === innings.battingTeamCode)?.name ?? innings.battingTeamCode} innings`} />) : <Panel><p className="p-6 text-sm text-muted-foreground">{error ? 'Scorecard could not be loaded.' : scorecard ? 'No innings aggregates are stored yet.' : 'Loading scorecard…'}</p></Panel>}
    <p className="text-sm text-muted-foreground">Player batting, bowling, and fall-of-wicket details are unavailable because they are not persisted for this match.</p>
  </div>
}

export function BackendCommentary() {
  const { match } = useMatchExperience()
  const [items, setItems] = useState<CommentaryDto[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const itemsRef = useRef<CommentaryDto[]>([])
  const mergeItems = useCallback((incoming: CommentaryDto[]) => {
    const merged = mergeCommentaryItems(itemsRef.current, incoming)
    itemsRef.current = merged
    setItems(merged)
    return merged
  }, [])
  const recoverAfter = useCallback(async (key: string) => {
    try {
      const result = await apiRequest<unknown>(`/api/matches/${encodeURIComponent(key)}/commentary?limit=100`)
      if (isCommentaryPage(result) && result.matchId === key) {
        const merged = mergeItems(result.items)
        if (merged.length) setCursor(commentaryCursor(merged.at(-1)!))
        setHasMore((current) => current || result.hasMore)
        setError(null)
      }
    } catch { setError('Commentary reconnecting; saved history is still available.') }
  }, [mergeItems])
  useEffect(() => {
    if (!match) return
    const controller = new AbortController(); itemsRef.current = []; setItems([]); setCursor(null); setHasMore(false); setError(null); setLoading(true)
    void apiRequest<unknown>(`/api/matches/${encodeURIComponent(match.id)}/commentary?limit=30`, controller.signal)
      .then((result) => { if (!isCommentaryPage(result) || result.matchId !== match.id) throw new ApiError('The backend returned invalid commentary.', 502); const merged = mergeItems(result.items); setCursor(result.hasMore && merged.length ? commentaryCursor(merged.at(-1)!) : null); setHasMore(result.hasMore) })
      .catch((cause) => { if (!(cause instanceof DOMException && cause.name === 'AbortError')) setError(cause instanceof Error ? cause.message : 'Could not load commentary.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [match?.id, mergeItems])
  useEffect(() => {
    if (!match || (match.status !== 'live' && match.status !== 'completed')) return
    return subscribeMatchFeed(match.id, match.lastSequence, (event) => {
      if (event.type === 'commentary' && event.matchId === match.id) mergeItems([event.item])
      if (event.type === 'state' && event.state === 'live') void recoverAfter(match.id)
    })
  }, [match?.id, match?.status, mergeItems, recoverAfter])
  async function loadMore() {
    if (!match || !cursor || loading) return
    setLoading(true); setError(null)
    try {
      const result = await apiRequest<unknown>(`/api/matches/${encodeURIComponent(match.id)}/commentary?limit=30&cursor=${encodeURIComponent(cursor)}`)
      if (!isCommentaryPage(result) || result.matchId !== match.id) throw new ApiError('The backend returned invalid commentary.', 502)
      const merged = mergeItems(result.items)
      setCursor(result.hasMore && merged.length ? commentaryCursor(merged.at(-1)!) : null)
      setHasMore(result.hasMore)
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load commentary.') }
    finally { setLoading(false) }
  }
  return <Panel><PanelHeader title="Persisted commentary" eyebrow="MATCH EVENTS · NEWEST FIRST" />{error && <p role="status" className="p-5 text-sm text-muted-foreground">{error}</p>}{items.length === 0 && loading && <p className="p-5 text-sm text-muted-foreground">Loading saved commentary…</p>}{items.length === 0 && !loading && !error && <p className="p-5 text-sm text-muted-foreground">No commentary has been persisted for this match. New delivery commentary appears here after it is saved.</p>}<ol className="divide-y divide-border px-5">{items.map((entry) => <li key={entry.id} className="py-4"><p className="text-sm leading-relaxed">{entry.text}</p><p className="mt-2 text-xs text-muted-foreground">{commentaryPositionLabel(entry) ? `${commentaryPositionLabel(entry)} · ` : ''}{entry.entryType.replaceAll('_', ' ')} · {entry.source === 'ai_assisted_template' ? 'AI-assisted template' : entry.source === 'ai' ? 'AI-generated' : entry.source === 'deterministic' ? 'Deterministic fallback' : 'Manual'} · {new Date(entry.occurredAt).toLocaleString()}</p></li>)}</ol>{hasMore && <button disabled={loading} onClick={() => void loadMore()} className="m-5 rounded-lg border border-border px-4 py-2 text-sm disabled:opacity-50">{loading ? 'Loading…' : 'Load more'}</button>}</Panel>
}

export function BackendStats() {
  const { match } = useMatchExperience()
  const [stats, setStats] = useState<StatsDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!match) return
    const controller = new AbortController(); setStats(null); setError(null)
    void apiRequest<unknown>(`/api/matches/${encodeURIComponent(match.id)}/stats`, controller.signal).then((result) => { if (!isStatsDto(result) || result.matchId !== match.id) throw new ApiError('The backend returned invalid statistics.', 502); setStats(result) }).catch((cause) => { if (!(cause instanceof DOMException && cause.name === 'AbortError')) setError(cause instanceof Error ? cause.message : 'Statistics unavailable.') })
    return () => controller.abort()
  }, [match?.id])
  if (!match) return null
  return <div className="flex flex-col gap-4">{error && <Panel><p role="alert" className="p-5 text-sm text-destructive">{error}</p></Panel>}
    <Panel><PanelHeader title="Persisted match aggregates" eyebrow="SCORE DATA" />{match.innings.length ? <div className="divide-y divide-border px-5">{match.innings.map((innings) => <div key={innings.number} className="flex items-center justify-between gap-3 py-4"><span className="text-sm">Innings {innings.number} · {innings.battingTeamCode}</span><span className="font-mono font-semibold">{innings.runs}/{innings.wickets} ({innings.overs})</span></div>)}</div> : <p className="p-5 text-sm text-muted-foreground">No innings aggregates are stored.</p>}</Panel>
    <Panel><PanelHeader title="Delivery analytics" eyebrow="HISTORY QUALITY" />{stats ? <div className="space-y-2 p-5 text-sm text-muted-foreground"><p>{stats.deliveryHistory.deliveryCount} persisted deliveries · history {stats.deliveryHistory.completeness}</p><p>{stats.analyticsAvailable ? 'Detailed analytics available.' : 'Run breakdown, partnerships, over progression, and win probability are not available from the persisted data.'}</p></div> : <p className="p-5 text-sm text-muted-foreground">{error ? 'Statistics could not be loaded.' : 'Loading persisted statistics…'}</p>}</Panel>
  </div>
}

export function UnavailableMatchFeature({ title, detail }: { title: string; detail: string }) {
  return <Panel><PanelHeader title={title} /><div className="p-6"><p className="text-sm text-muted-foreground">{detail}</p><p className="mt-3 text-xs text-muted-foreground">This feature is not connected to a verified backend service yet. No sample activity is shown as live data.</p></div></Panel>
}
