import { matchHref } from '@/lib/match-route'
import type { MatchStatus, MatchSummary } from '@/lib/types'

export type SearchResultCategory = 'matches' | 'teams' | 'players' | 'competitions'

export interface MatchSearchResult {
  id: string
  category: 'matches'
  title: string
  subtitle: string
  href: string
  status: MatchStatus
  isDemo: boolean
  isSample: boolean
  keywords: string
}

export interface TeamSearchResult {
  id: string
  category: 'teams'
  title: string
  subtitle: string
  href: string
  code: string
  flag: [string, string, string]
  keywords: string
}

export interface PlayerSearchResult {
  id: string
  category: 'players'
  title: string
  subtitle: string
  href: string
  matchId: string
  isSample: boolean
  keywords: string
}

export interface CompetitionSearchResult {
  id: string
  category: 'competitions'
  title: string
  subtitle: string
  href: string
  keywords: string
}

export type GlobalSearchResult =
  | MatchSearchResult
  | TeamSearchResult
  | PlayerSearchResult
  | CompetitionSearchResult

export interface GroupedSearchResults {
  matches: MatchSearchResult[]
  teams: TeamSearchResult[]
  players: PlayerSearchResult[]
  competitions: CompetitionSearchResult[]
}

interface SearchIndex {
  matches: MatchSearchResult[]
  teams: TeamSearchResult[]
  players: PlayerSearchResult[]
  competitions: CompetitionSearchResult[]
}

function buildSearchIndex(fixtures: MatchSummary[]): SearchIndex {
  const matchResults: MatchSearchResult[] = fixtures.map((m) => {
    const [home, away] = m.teams
    const title = `${home.name} vs ${away.name}`
    return {
      id: `match-${m.id}`,
      category: 'matches',
      title,
      subtitle: `${m.competition} · ${m.matchLabel} · ${m.city}`,
      href: matchHref(m.id),
      status: m.status,
      isDemo: m.dataKind === 'simulated',
      isSample: m.isSample,
      keywords: [title, home.code, away.code, m.competition, m.matchLabel, m.format, m.venue, m.city]
        .join(' ')
        .toLowerCase(),
    }
  })

  const teamMap = new Map<string, { name: string; code: string; flag: [string, string, string]; count: number }>()
  const compMap = new Map<string, { count: number; formats: Set<string> }>()
  const players: PlayerSearchResult[] = []

  for (const m of fixtures) {
    for (const team of m.teams) {
      const existing = teamMap.get(team.code)
      if (existing) {
        existing.count += 1
      } else {
        teamMap.set(team.code, { name: team.name, code: team.code, flag: team.flag, count: 1 })
      }
    }

    const comp = compMap.get(m.competition)
    if (comp) {
      comp.count += 1
      comp.formats.add(m.format)
    } else {
      compMap.set(m.competition, { count: 1, formats: new Set([m.format]) })
    }

  }

  const teamResults: TeamSearchResult[] = [...teamMap.values()].map((t) => ({
    id: `team-${t.code}`,
    category: 'teams',
    title: t.name,
    subtitle: `${t.code} · ${t.count} ${t.count === 1 ? 'fixture' : 'fixtures'}`,
    href: `/matches?q=${encodeURIComponent(t.code)}`,
    code: t.code,
    flag: t.flag,
    keywords: `${t.name} ${t.code}`.toLowerCase(),
  }))

  const competitionResults: CompetitionSearchResult[] = [...compMap.entries()].map(([name, info]) => ({
    id: `comp-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    category: 'competitions',
    title: name,
    subtitle: `${info.count} ${info.count === 1 ? 'match' : 'matches'} · ${[...info.formats].join(', ')}`,
    href: `/matches?q=${encodeURIComponent(name)}`,
    keywords: `${name} ${[...info.formats].join(' ')}`.toLowerCase(),
  }))

  return {
    matches: matchResults,
    teams: teamResults,
    players,
    competitions: competitionResults,
  }
}

export function searchGlobalCricket(rawQuery: string, fixtures: MatchSummary[] = []): GroupedSearchResults {
  const query = rawQuery.trim().toLowerCase()
  const index = buildSearchIndex(fixtures)

  if (!query) {
    return {
      matches: index.matches.slice(0, 4),
      teams: [],
      players: [],
      competitions: [],
    }
  }

  const matches = index.matches
    .filter((r) => r.keywords.includes(query))
    .sort((a, b) => Number(b.isDemo) - Number(a.isDemo))
    .slice(0, 5)
  const teams = index.teams.filter((r) => r.keywords.includes(query)).slice(0, 4)
  const players = index.players.filter((r) => r.keywords.includes(query)).slice(0, 6)
  const competitions = index.competitions.filter((r) => r.keywords.includes(query)).slice(0, 4)

  return { matches, teams, players, competitions }
}

export function flattenSearchResults(grouped: GroupedSearchResults): GlobalSearchResult[] {
  return [...grouped.matches, ...grouped.teams, ...grouped.players, ...grouped.competitions]
}
