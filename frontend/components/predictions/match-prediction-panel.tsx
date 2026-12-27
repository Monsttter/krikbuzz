'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Check, Lock, Radio } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api/client'
import { submitPrediction } from '@/lib/api/predictions'
import type { PredictionBucket, SubmitPredictionRequest } from '@/lib/api/types'
import { useAuth } from '@/lib/auth/auth-provider'
import { useMatchExperience } from '@/lib/hooks/match-experience'
import { usePredictionHistory } from '@/lib/hooks/use-prediction-data'
import { usePredictionLifecycle } from '@/lib/hooks/use-prediction-lifecycle'
import { usePredictionOpportunity } from '@/lib/hooks/use-prediction-opportunity'
import { canSubmitPrediction, predictionConflictMessage, predictionRoundLabel, selectionForTarget } from '@/lib/predictions/presentation'
import { historyRetryDelayMs } from '@/lib/predictions/history-retry'
import { PredictionHistoryList } from '@/components/predictions/prediction-history-list'
import { cn } from '@/lib/utils'
import { Panel, PanelHeader, PageHeading } from '@/components/shared/panel'

const BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+']

interface LocalSelection { targetKey: string; bucket: PredictionBucket }
interface AcceptedPick { targetKey: string; userId: string; target: SubmitPredictionRequest }

export function MatchPredictionScreen({ matchKey, showHistory = true }: { matchKey: string; showHistory?: boolean }) {
  const { match } = useMatchExperience()
  const { user, loading: authLoading, refreshSession } = useAuth()
  const opportunity = usePredictionOpportunity(matchKey, user?.id ?? null)
  const history = usePredictionHistory(user?.id ?? null, 20, 0)
  const [selection, setSelection] = useState<LocalSelection | null>(null)
  const [accepted, setAccepted] = useState<AcceptedPick | null>(null)
  const [pendingTarget, setPendingTarget] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const submitting = useRef(false)
  const currentUserId = useRef<string | null>(user?.id ?? null)
  currentUserId.current = user?.id ?? null

  function refreshHistoryIfRecoverable(): void {
    if (history.error instanceof ApiError && historyRetryDelayMs(history.error.status, 1, history.error.retryAfter) === null) return
    void history.mutate()
  }

  useEffect(() => { if (opportunity.isUnauthorized) void refreshSession().catch(() => undefined) }, [opportunity.isUnauthorized, refreshSession])

  usePredictionLifecycle(matchKey, match, () => {
    void opportunity.refresh()
    refreshHistoryIfRecoverable()
  }, () => {
    void opportunity.refresh()
    refreshHistoryIfRecoverable()
  })

  const target = opportunity.data?.opportunity ?? null
  const targetKey = target ? `${matchKey}:${target.innings}:${target.over}` : null
  useEffect(() => {
    setSelection((current) => current?.targetKey === targetKey ? current : null)
    setAccepted((current) => current?.userId === (user?.id ?? null) ? current : null)
    setMessage(null)
  }, [targetKey, user?.id])
  const selectedBucket = selectionForTarget(selection, targetKey)?.bucket ?? null
  const backendAccepted = target?.existingPrediction?.bucket ?? null
  const acceptedBucket = backendAccepted ?? (targetKey && accepted?.targetKey === targetKey && accepted.userId === user?.id ? accepted.target.bucket : null)
  const isPending = pendingTarget !== null
  const supported = !!match && (match.format === 'T20' || match.format === 'ODI')
  const canSubmit = target ? canSubmitPrediction({ userId: user?.id ?? null, matchStatus: match?.status ?? '', formatSupported: supported,
    roundStatus: target.status, hasRecordedPick: !!target.existingPrediction || !!acceptedBucket, busy: isPending, selected: !!selectedBucket }) : false
  const innings = target && match?.innings.find((item) => item.number === target.innings)
  const battingTeam = innings && match?.teams.find((team) => team.code === innings.battingTeamCode)

  async function submit(): Promise<void> {
    if (!target || !selectedBucket || !user || submitting.current) return
    const submittedTarget: SubmitPredictionRequest = { innings: target.innings, over: target.over, bucket: selectedBucket }
    const submittedKey = `${matchKey}:${submittedTarget.innings}:${submittedTarget.over}`
    const submittedUserId = user.id
    submitting.current = true
    setPendingTarget(submittedKey)
    setMessage(null)
    try {
      const response = await submitPrediction(matchKey, submittedTarget)
      if (response.prediction.innings !== submittedTarget.innings || response.prediction.over !== submittedTarget.over) {
        throw new ApiError('The accepted prediction did not match the selected target.', 502)
      }
      if (currentUserId.current !== submittedUserId) return
      setAccepted({ targetKey: submittedKey, userId: submittedUserId, target: submittedTarget })
      setSelection(null)
      setMessage(`Accepted: innings ${submittedTarget.innings}, over ${submittedTarget.over}, ${submittedTarget.bucket}.`)
      toast.success('Prediction accepted', { description: `Over ${submittedTarget.over} · ${submittedTarget.bucket}` })
      void opportunity.refresh()
      refreshHistoryIfRecoverable()
    } catch (cause) {
      if (currentUserId.current !== submittedUserId) return
      if (cause instanceof ApiError && cause.status === 401) {
        setMessage('Your session expired. Sign in again before submitting.')
        await refreshSession().catch(() => undefined)
      } else if (cause instanceof ApiError && cause.status === 409) {
        const duplicate = predictionConflictMessage(cause.message) === 'duplicate'
        setMessage(duplicate ? 'A prediction is already recorded for that over. Your existing pick is unchanged.' : 'That over has started or the target changed. The current opportunity is being refreshed.')
        void opportunity.refresh()
        refreshHistoryIfRecoverable()
      } else {
        setMessage(cause instanceof Error ? cause.message : 'Submission failed. Your selection is still available to retry.')
      }
    } finally {
      submitting.current = false
      setPendingTarget((current) => current === submittedKey ? null : current)
    }
  }

  const pageDescription = match ? `${match.teams[0].name} vs ${match.teams[1].name} · ${match.competition}` : 'Server-authoritative next-over predictions.'

  return <div className="mx-auto flex max-w-5xl flex-col gap-6">
    <PageHeading title="Match predictions" description={pageDescription} />
    {match?.dataKind === 'simulated' && <p className="inline-flex w-fit items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-semibold text-primary"><Radio className="size-3.5" aria-hidden="true" /> SIMULATED MATCH</p>}
    {!match && <Panel><p className="p-5 text-sm text-muted-foreground">Loading match context…</p></Panel>}
    {match && <Panel aria-labelledby="prediction-panel-title">
      <PanelHeader id="prediction-panel-title" title="Predict the next over" eyebrow={match.matchLabel ?? match.format} action={innings ? <span className="font-mono text-sm">{innings.runs}/{innings.wickets} · {innings.overs}</span> : undefined} />
      {opportunity.loading && !opportunity.data && <p className="p-5 text-sm text-muted-foreground">Loading current prediction opportunity…</p>}
      {opportunity.error && <p role="alert" className={cn('px-5 pt-4 text-sm', opportunity.data ? 'text-muted-foreground' : 'text-destructive')}>{opportunity.isUnauthorized ? 'Your session expired. Sign in again to view your pick.' : opportunity.error.message}</p>}
      {opportunity.data && target && <div className="flex flex-col gap-5 p-5 md:p-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><p className="text-xs text-muted-foreground">Innings {target.innings} · {battingTeam?.name ?? innings?.battingTeamCode ?? 'Batting team unavailable'}</p><h2 className="mt-1 text-xl font-semibold">How many runs will be scored in over {target.over}?</h2></div>
          <span className="rounded-full bg-primary/15 px-2.5 py-1 text-[11px] font-semibold text-primary">10 exact · 3 adjacent · 0 otherwise</span>
        </div>
        <fieldset disabled={!user || !!acceptedBucket || !!target.existingPrediction || target.status !== 'open' || isPending || !supported || match.status !== 'live'} className="grid gap-3 sm:grid-cols-3">
          <legend className="sr-only">Choose the total runs scored in over {target.over}</legend>
          {BUCKETS.map((bucket) => {
            const selected = selectedBucket === bucket || acceptedBucket === bucket
            return <label key={bucket} className={cn('relative flex cursor-pointer items-center justify-between rounded-xl border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring', selected ? 'border-primary bg-primary/10' : 'border-border hover:border-muted-foreground/50', (!user || acceptedBucket || target.existingPrediction || isPending || !supported || match.status !== 'live') && 'cursor-default opacity-80')}>
              <input type="radio" name={`prediction-${targetKey}`} value={bucket} checked={selected} onChange={() => setSelection({ targetKey: targetKey!, bucket })} className="sr-only" />
              <span className="font-mono text-xl font-semibold tabular-nums">{bucket}</span>
              {selected && <span className="flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">{acceptedBucket ? <Lock className="size-3" aria-hidden="true" /> : <Check className="size-3" aria-hidden="true" />}</span>}
            </label>
          })}
        </fieldset>
        {acceptedBucket && <p className="text-sm text-primary">Your pick: {acceptedBucket} · {predictionRoundLabel(target.existingPrediction) ?? (accepted?.targetKey === targetKey ? 'accepted by the backend' : 'recorded')}</p>}
        {!target.existingPrediction && target.status !== 'open' && <p role="status" className="text-sm text-muted-foreground">{target.status === 'locked' ? 'This prediction round is locked.' : target.status === 'settled' ? 'This prediction round has settled.' : 'This prediction round was voided.'}</p>}
        {isPending && <p role="status" className="text-sm text-muted-foreground">Submitting the captured prediction target {pendingTarget}…</p>}
        {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
        {!user && !authLoading && <p className="text-sm text-muted-foreground"><Link href="/login" className="font-semibold text-primary hover:underline">Sign in</Link> to submit one immutable prediction. You can view the current opportunity as a guest.</p>}
        {authLoading && !user && <p className="text-sm text-muted-foreground">Checking sign-in status…</p>}
        {supported && match.status === 'live' && target.status === 'open' && !target.existingPrediction && !acceptedBucket && <button type="button" onClick={() => void submit()} disabled={!canSubmit} className="h-11 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40">{isPending ? 'Submitting…' : 'Submit prediction'}</button>}
        {target.settlement && <p className="rounded-xl border border-border bg-background/40 p-4 text-sm">Settled: {target.settlement.actualRuns} runs ({target.settlement.actualBucket}). Your awarded points are shown in history.</p>}
      </div>}
      {opportunity.data && !target && <div className="p-5 text-sm text-muted-foreground">{!supported ? 'Predictions are unavailable for this match format.' : match.status === 'scheduled' ? 'Prediction opportunities open only when an innings is active.' : match.status === 'live' ? 'There is no eligible over to predict right now. No historical outcome has been inferred.' : 'This match is complete or inactive. New predictions are closed; your settled history remains available below.'}</div>}
      {!opportunity.data && !opportunity.loading && opportunity.error && <div className="p-5"><button type="button" onClick={() => void opportunity.refresh()} className="rounded-lg border border-border px-3 py-2 text-sm hover:border-primary/50">Retry</button></div>}
      {opportunity.refreshing && <p className="px-5 pb-4 text-xs text-muted-foreground">Refreshing authoritative prediction state…</p>}
      {match.status === 'live' && !supported && <p className="px-5 pb-5 text-xs text-muted-foreground">This match format does not have an authoritative prediction delivery stream yet.</p>}
    </Panel>}
    <Panel><PanelHeader title="How scoring works" /><ul className="grid gap-2 p-5 text-sm text-muted-foreground sm:grid-cols-3"><li><strong className="text-foreground">Exact</strong> bucket: 10 points</li><li><strong className="text-foreground">Adjacent</strong> bucket: 3 points</li><li><strong className="text-foreground">Other</strong> bucket: 0 points</li></ul><p className="px-5 pb-5 text-xs text-muted-foreground">The backend locks a pick when the first delivery attempt of the over commits. Wides and no-balls also start the over. There is no countdown.</p></Panel>
    {showHistory && <PredictionHistoryList userId={user?.id ?? null} matchKey={matchKey} matchNames={new Map(match ? [[matchKey, `${match.teams[0].name} vs ${match.teams[1].name}`]] : [])} />}
  </div>
}
