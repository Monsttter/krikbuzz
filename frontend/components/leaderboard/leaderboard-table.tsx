'use client'

import { useEffect, useState } from 'react'
import type { LeaderboardEntryDto } from '@/lib/api/types'
import type { PredictionLifecycleMatch } from '@/lib/realtime/prediction-lifecycle'
import { useLeaderboard } from '@/lib/hooks/use-prediction-data'
import { usePredictionLifecycle } from '@/lib/hooks/use-prediction-lifecycle'
import { Panel, PanelHeader } from '@/components/shared/panel'

const PAGE_SIZE = 25

export function LeaderboardTable({ matchKey, match = null }: { matchKey?: string; match?: PredictionLifecycleMatch | null }) {
  const [offset, setOffset] = useState(0)
  const [pages, setPages] = useState<Array<{ scope: string; offset: number; entries: LeaderboardEntryDto[] }>>([])
  const scope = matchKey ?? 'global'
  const leaderboard = useLeaderboard(matchKey, matchKey ? 0 : 30_000, PAGE_SIZE, offset)
  usePredictionLifecycle(matchKey ?? '', match, () => undefined, () => { void leaderboard.mutate() })

  useEffect(() => { setOffset(0); setPages([]) }, [scope])
  useEffect(() => {
    const page = leaderboard.data
    if (!page || page.limit !== PAGE_SIZE || page.offset !== offset) return
    if (matchKey ? page.scope.type !== 'match' || page.scope.matchKey !== matchKey : page.scope.type !== 'global') return
    setPages((current) => [...current.filter((item) => item.scope !== scope || item.offset !== page.offset), { scope, offset: page.offset, entries: page.entries }].sort((a, b) => a.offset - b.offset))
  }, [leaderboard.data, matchKey, offset, scope])

  const entries = pages.filter((page) => page.scope === scope).flatMap((page) => page.entries)
  const currentPageReady = leaderboard.data?.offset === offset
  const canLoadMore = Boolean(currentPageReady && leaderboard.data?.entries.length === PAGE_SIZE)
  return <Panel className="overflow-hidden">
    <PanelHeader title={matchKey ? 'Match leaderboard' : 'Global leaderboard'} eyebrow="Verified prediction points" />
    {leaderboard.isLoading && !leaderboard.data && <p className="p-5 text-sm text-muted-foreground">Loading standings…</p>}
    {leaderboard.error && <p role="alert" className={`px-5 pt-4 text-sm ${entries.length ? 'text-muted-foreground' : 'text-destructive'}`}>Could not load standings. Existing results remain visible when available.</p>}
    {!leaderboard.isLoading && !leaderboard.error && entries.length === 0 && <p className="p-5 text-sm text-muted-foreground">No settled predictions are on the leaderboard yet.</p>}
    {entries.length > 0 && <div className="overflow-x-auto px-2 pb-2 pt-4"><table className="w-full min-w-[550px] text-sm">
      <caption className="sr-only">Prediction leaderboard</caption>
      <thead><tr className="border-b border-border text-left text-[11px] tracking-wide text-muted-foreground"><th className="px-3 py-2">RANK</th><th className="py-2">FAN</th><th className="px-3 py-2 text-right">SETTLED</th><th className="px-3 py-2 text-right">EXACT</th><th className="px-3 py-2 text-right">ADJACENT</th><th className="px-3 py-2 text-right">POINTS</th></tr></thead>
      <tbody>{entries.map((entry, index) => <LeaderboardRow key={`${entry.rank}:${entry.displayName}:${index}`} entry={entry} />)}</tbody>
    </table></div>}
    {currentPageReady && offset > 0 && <div className="px-5 pb-5"><button type="button" onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))} className="mr-2 rounded-lg border border-border px-3 py-2 text-sm hover:border-primary/50">Previous</button>{canLoadMore && <button type="button" onClick={() => setOffset((value) => value + PAGE_SIZE)} className="rounded-lg border border-border px-3 py-2 text-sm hover:border-primary/50">Load more</button>}</div>}
    {currentPageReady && offset === 0 && canLoadMore && <div className="px-5 pb-5"><button type="button" onClick={() => setOffset((value) => value + PAGE_SIZE)} className="rounded-lg border border-border px-3 py-2 text-sm hover:border-primary/50">Load more</button></div>}
  </Panel>
}

function LeaderboardRow({ entry }: { entry: LeaderboardEntryDto }) {
  return <tr className="border-b border-border/60 last:border-b-0"><td className="px-3 py-3 font-mono text-muted-foreground">{entry.rank}</td><th scope="row" className="py-3 text-left font-medium">{entry.displayName}</th><td className="px-3 py-3 text-right tabular-nums">{entry.settledPredictions}</td><td className="px-3 py-3 text-right tabular-nums">{entry.exactPredictions}</td><td className="px-3 py-3 text-right tabular-nums">{entry.adjacentPredictions}</td><td className="px-3 py-3 text-right font-mono font-semibold text-primary tabular-nums">{entry.points.toLocaleString()}</td></tr>
}
