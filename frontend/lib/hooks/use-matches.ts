'use client'

import useSWR from 'swr'
import { apiRequest, assertMatchDto, isRecord } from '@/lib/api/client'
import { toMatchSummary } from '@/lib/api/mapping'
import type { SimulatorStatusDto } from '@/lib/api/types'
import type { MatchSummary } from '@/lib/types'
import { mergeRealtimeMatchSummaries } from '@/lib/realtime/match-listing-state'

export interface MatchesResponse { matches: MatchSummary[]; currentMatchId: string | null }

async function fetchMatches(path: string): Promise<MatchesResponse> {
  const [payload, simulator] = await Promise.all([
    apiRequest<unknown>(path),
    apiRequest<SimulatorStatusDto>('/api/matches/simulator/status').catch(() => null),
  ])
  if (!isRecord(payload) || !Array.isArray(payload.matches)) throw new Error('The backend returned an invalid match list.')
  const matches = payload.matches.map((value) => { assertMatchDto(value); return toMatchSummary(value) })
  if (simulator?.currentMatchId && !matches.some((match) => match.id === simulator.currentMatchId)) {
    try {
      const current = await apiRequest<unknown>(`/api/matches/${encodeURIComponent(simulator.currentMatchId)}`)
      assertMatchDto(current)
      matches.unshift(toMatchSummary(current))
    } catch { /* Keep the healthy list if simulator discovery raced a rotation. */ }
  }
  return { matches: mergeRealtimeMatchSummaries(matches), currentMatchId: simulator?.currentMatchId ?? null }
}

export function useMatches(options: { refreshInterval?: number } = {}) {
  return useSWR<MatchesResponse>('/api/matches?limit=100', fetchMatches, {
    refreshInterval: options.refreshInterval ?? 0, revalidateOnFocus: true, keepPreviousData: true,
  })
}

export function useSimulatorStatus(refreshInterval = 0) {
  return useSWR<SimulatorStatusDto>('/api/matches/simulator/status', (path: string) => apiRequest<SimulatorStatusDto>(path), {
    refreshInterval, revalidateOnFocus: true,
  })
}
