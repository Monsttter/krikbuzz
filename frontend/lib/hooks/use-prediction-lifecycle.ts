'use client'

import { useEffect, useRef } from 'react'
import type { PredictionLifecycleMatch } from '@/lib/realtime/prediction-lifecycle'
import { predictionLifecycleChange } from '@/lib/realtime/prediction-lifecycle'
import { PredictionReconciliationBatch } from '@/lib/realtime/prediction-reconciliation'
import { subscribeMatchFeed } from '@/lib/realtime/match-feed'

export function usePredictionLifecycle(
  matchKey: string,
  match: PredictionLifecycleMatch | null,
  onOpportunity: () => void,
  onSettlement: () => void,
) {
  const matchRef = useRef(match)
  const callbacks = useRef({ onOpportunity, onSettlement })
  matchRef.current = match
  callbacks.current = { onOpportunity, onSettlement }

  useEffect(() => {
    if (!match || match.status !== 'live') return
    const batch = new PredictionReconciliationBatch((change) => {
      if (change.opportunity) callbacks.current.onOpportunity()
      if (change.settlement) callbacks.current.onSettlement()
    })
    const unsubscribe = subscribeMatchFeed(matchKey, match.lastSequence, (event) => {
      if (event.type !== 'ball') return
      batch.add(predictionLifecycleChange(event.ball, matchRef.current))
    })
    return () => {
      unsubscribe()
      batch.dispose()
    }
  }, [matchKey, match?.status])
}
