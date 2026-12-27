'use client'

import useSWR from 'swr'
import { getLeaderboard, getPredictionHistory } from '@/lib/api/predictions'
import { predictionHistoryCacheKey } from '@/lib/predictions/presentation'
import { historyRetryDelayMs } from '@/lib/predictions/history-retry'
import { ApiError } from '@/lib/api/client'

export function usePredictionHistory(userId: string | null, limit = 25, offset = 0) {
  const key = predictionHistoryCacheKey(userId, limit, offset)
  return useSWR(key, ([, , pageLimit, pageOffset]) => getPredictionHistory(pageLimit, pageOffset), {
    keepPreviousData: false,
    revalidateOnFocus: true,
    refreshInterval: 0,
    shouldRetryOnError: true,
    onErrorRetry(error, _key, _config, revalidate, { retryCount }) {
      const delay = historyRetryDelayMs(error instanceof ApiError ? error.status : 400, retryCount, error instanceof ApiError ? error.retryAfter : null)
      if (delay === null) return
      setTimeout(() => { void revalidate({ retryCount }) }, delay)
    },
  })
}

export function useLeaderboard(matchKey?: string, refreshInterval = 0, limit = 25, offset = 0) {
  const key = matchKey ? [`/api/matches/${encodeURIComponent(matchKey)}/leaderboard`, matchKey, limit, offset] as const : ['/api/leaderboard', 'global', limit, offset] as const
  return useSWR(key, ([_path, scope, pageLimit, pageOffset]: readonly [string, string, number, number]) => getLeaderboard(scope === 'global' ? undefined : scope, pageLimit, pageOffset), {
    keepPreviousData: true,
    revalidateOnFocus: true,
    refreshInterval,
  })
}
