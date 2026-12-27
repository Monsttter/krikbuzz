'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ApiError } from '@/lib/api/client'
import type { PredictionHistoryItem } from '@/lib/api/types'
import { usePredictionHistory } from '@/lib/hooks/use-prediction-data'
import { useAuth } from '@/lib/auth/auth-provider'
import { predictionHistoryLabel } from '@/lib/predictions/presentation'
import { cn } from '@/lib/utils'
import { Panel, PanelHeader } from '@/components/shared/panel'

const PAGE_SIZE = 20

export function PredictionHistoryList({ userId, matchKey, matchNames }: {
  userId: string | null
  matchKey?: string
  matchNames?: ReadonlyMap<string, string>
}) {
  const [offset, setOffset] = useState(0)
  const [owner, setOwner] = useState(userId)
  const [rows, setRows] = useState<PredictionHistoryItem[]>([])
  const history = usePredictionHistory(userId, PAGE_SIZE, offset)
  const { refreshSession } = useAuth()

  useEffect(() => {
    if (history.error instanceof ApiError && history.error.status === 401) void refreshSession().catch(() => undefined)
  }, [history.error, refreshSession])

  useEffect(() => {
    if (owner !== userId) {
      setOwner(userId)
      setOffset(0)
      setRows([])
    }
  }, [owner, userId])

  useEffect(() => {
    if (!userId || owner !== userId || !history.data) return
    setRows((current) => {
      const merged = new Map(current.map((item) => [`${item.matchKey}:${item.innings}:${item.over}`, item]))
      for (const item of history.data!.predictions) merged.set(`${item.matchKey}:${item.innings}:${item.over}`, item)
      return [...merged.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    })
  }, [history.data, owner, userId])

  const visibleRows = useMemo(() => (owner === userId ? rows : []).filter((item) => !matchKey || item.matchKey === matchKey), [matchKey, owner, rows, userId])
  if (!userId) return <Panel><PanelHeader title="Your prediction history" /><p className="p-5 text-sm text-muted-foreground">Sign in to view your private prediction history.</p></Panel>
  const currentPage = history.data
  const canLoadMore = Boolean(currentPage && currentPage.predictions.length === PAGE_SIZE)
  const error = history.error instanceof ApiError && history.error.status === 401
    ? 'Your session expired. Sign in again to view private history.'
    : history.error instanceof Error ? history.error.message : null

  return <Panel>
    <PanelHeader title={matchKey ? 'Your predictions for this match' : 'Your prediction history'} />
    {history.isLoading && visibleRows.length === 0 ? <p className="p-5 text-sm text-muted-foreground">Loading prediction history…</p> : null}
    {error && <div role="alert" className={cn('flex flex-wrap items-center justify-between gap-3 px-5 pt-4 text-sm', visibleRows.length ? 'text-muted-foreground' : 'text-destructive')}><span>{error}</span><button type="button" onClick={() => void history.mutate()} disabled={history.isValidating} className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:border-primary/50 disabled:opacity-50">{history.isValidating ? 'Retrying…' : 'Retry'}</button></div>}
    {history.isValidating && visibleRows.length > 0 && !error && <p role="status" className="px-5 pt-3 text-xs text-muted-foreground">Refreshing prediction history…</p>}
    {!history.isLoading && !error && visibleRows.length === 0 && <p className="p-5 text-sm text-muted-foreground">No predictions have been submitted yet.</p>}
    {visibleRows.length > 0 && <ol className="divide-y divide-border px-5">
      {visibleRows.map((item) => <li key={`${item.matchKey}:${item.innings}:${item.over}`} className="py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Link href={`/matches/${encodeURIComponent(item.matchKey)}/predictions`} className="text-sm font-semibold hover:text-primary">
              {matchNames?.get(item.matchKey) ?? item.matchKey}
            </Link>
            <p className="mt-1 text-xs text-muted-foreground">Innings {item.innings} · Over {item.over} · Picked {item.bucket}</p>
          </div>
          <span className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground">{predictionHistoryLabel(item)}</span>
        </div>
        {item.status === 'settled' && <p className="mt-2 text-xs text-muted-foreground">
          Actual: {item.actualRuns} runs ({item.actualBucket}) · {item.awardedPoints} points
        </p>}
      </li>)}
    </ol>}
    {canLoadMore && <div className="px-5 pb-5 pt-3"><button type="button" onClick={() => setOffset((value) => value + PAGE_SIZE)} disabled={history.isLoading} className="rounded-lg border border-border px-3 py-2 text-sm font-medium hover:border-primary/50 disabled:opacity-50">{history.isLoading ? 'Loading…' : 'Load more'}</button></div>}
  </Panel>
}
