import type { Metadata } from 'next'
import type { MatchSummary } from '@/lib/types'

export type MatchRouteParams = { params: Promise<{ id: string }> }

export const MATCH_SECTIONS = [
  { id: 'overview', segment: '', label: 'Overview' },
  { id: 'scorecard', segment: 'scorecard', label: 'Scorecard' },
  { id: 'commentary', segment: 'commentary', label: 'Commentary' },
  { id: 'stats', segment: 'stats', label: 'Stats' },
  { id: 'predictions', segment: 'predictions', label: 'Predictions' },
  { id: 'leaderboard', segment: 'leaderboard', label: 'Leaderboard' },
  { id: 'fan-zone', segment: 'fan-zone', label: 'Fan Zone' },
  { id: 'ask', segment: 'ask', label: 'Ask the Match' },
] as const

export type MatchSectionId = (typeof MATCH_SECTIONS)[number]['id']

export function matchHref(matchId: string, segment = '') {
  return segment ? `/matches/${matchId}/${segment}` : `/matches/${matchId}`
}

export function matchMetadata(match: MatchSummary, section?: string): Metadata {
  const versus = `${match.teams[0].name} vs ${match.teams[1].name}`
  return {
    title: section ? `${section} · ${versus}` : `${versus} · ${match.matchLabel}`,
    description: `${match.competition} at ${match.venue}, ${match.city}.`,
  }
}
