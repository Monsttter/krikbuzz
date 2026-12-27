import type { MatchSummary } from '@/lib/types'

const realtimeSnapshots = new Map<string, MatchSummary>()

export function rememberRealtimeMatchSummary(match: MatchSummary): void {
  realtimeSnapshots.set(match.id, match)
}

export function mergeRealtimeMatchSummaries(matches: MatchSummary[]): MatchSummary[] {
  return matches.map((match) => {
    const realtime = realtimeSnapshots.get(match.id)
    if (match.status !== 'LIVE') {
      realtimeSnapshots.delete(match.id)
      return match
    }
    if (!realtime || (realtime.lastSequence ?? 0) <= (match.lastSequence ?? 0)) {
      if (realtime) realtimeSnapshots.set(match.id, match)
      return match
    }
    return {
      ...match,
      scores: realtime.scores,
      situation: realtime.situation,
      lastSequence: realtime.lastSequence,
    }
  })
}

export function matchListPresentation(hasData: boolean, isLoading: boolean, hasError: boolean) {
  return {
    showInitialSkeleton: !hasData && isLoading,
    showInitialError: !hasData && hasError,
    showStaleNotice: hasData && hasError,
  }
}
