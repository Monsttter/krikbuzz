'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '@/lib/api/client'
import { getCurrentPrediction } from '@/lib/api/predictions'
import type { PredictionCurrentResponse } from '@/lib/api/types'

interface DataState { key: string; value: PredictionCurrentResponse }
interface ErrorState { key: string; error: Error }

export function usePredictionOpportunity(matchKey: string, userId: string | null) {
  const key = `${matchKey}\u0000${userId ?? 'guest'}`
  const activeKey = useRef(key)
  activeKey.current = key
  const refreshEpoch = useRef(0)
  const flight = useRef<{ key: string; promise: Promise<void> } | null>(null)
  const [data, setData] = useState<DataState | null>(null)
  const [failure, setFailure] = useState<ErrorState | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const request = useCallback((force: boolean): Promise<void> => {
    if (flight.current?.key === key) {
      if (force) refreshEpoch.current += 1
      return flight.current.promise
    }
    refreshEpoch.current += 1
    setBusyKey(key)
    const request = (async () => {
      while (activeKey.current === key) {
        const epoch = refreshEpoch.current
        try {
          const value = await getCurrentPrediction(matchKey)
          if (activeKey.current !== key) return
          if (epoch !== refreshEpoch.current) continue
          setData({ key, value })
          setFailure(null)
          return
        } catch (cause) {
          if (activeKey.current !== key) return
          if (epoch !== refreshEpoch.current) continue
          setFailure({ key, error: cause instanceof Error ? cause : new Error('Prediction status is unavailable.') })
          return
        }
      }
    })().finally(() => {
      if (flight.current?.promise === request) flight.current = null
      if (activeKey.current === key) setBusyKey(null)
    })
    flight.current = { key, promise: request }
    return request
  }, [key, matchKey])

  const refresh = useCallback(() => request(true), [request])
  const initialLoad = useCallback(() => request(false), [request])
  useEffect(() => { void initialLoad() }, [initialLoad])

  const current = data?.key === key ? data.value : null
  const error = failure?.key === key ? failure.error : null
  const loading = current === null && (busyKey === key || failure?.key !== key)
  return { data: current, error, loading, refreshing: busyKey === key && current !== null, refresh, isUnauthorized: error instanceof ApiError && error.status === 401 }
}
