export type MatchStatus = 'scheduled' | 'live' | 'completed' | 'abandoned' | 'postponed'
export type MatchFormat = 'T20' | 'ODI' | 'Test'
export type DataKind = 'genuine' | 'simulated'

export interface TeamDto {
  code: string
  name: string
  shortName: string
}

export interface InningsDto {
  number: number
  battingTeamCode: string
  bowlingTeamCode: string
  runs: number
  wickets: number
  legalBalls: number
  overs: string
  targetRuns: number | null
  oversLimit: number | null
  isComplete: boolean
  extras: {
    wides: number | null
    noBalls: number | null
    byes: number | null
    legByes: number | null
  }
}

export interface MatchDto {
  id: string
  dataKind: DataKind
  status: MatchStatus
  competition: string
  matchLabel: string | null
  format: MatchFormat
  venue: string | null
  city: string | null
  startsAt: string | null
  tossSummary: string | null
  totalOvers: number | null
  result: string | null
  winnerTeamCode: string | null
  simulatorMatchNumber: number | null
  lastSequence: number
  activeInningsNumber: number | null
  teams: [TeamDto, TeamDto]
  innings: InningsDto[]
}

export interface CommentaryDto {
  id: string
  entryType: 'delivery' | 'innings_break' | 'match_event' | 'general'
  text: string
  aiGenerated: boolean
  occurredAt: string
  deliverySequence: number | null
  source: 'ai' | 'ai_assisted_template' | 'deterministic' | 'manual'
  delivery: null | { inningsNumber: number; notation: string; attempt: number; batter: string | null; bowler: string | null }
}

export interface DeliveryScoreSnapshotDto {
  runs: number
  wickets: number
  legalBalls: number
  extras: InningsDto['extras']
}

export interface MatchBallDto {
  sequence: number
  inningsNumber: number
  overNumber: number
  deliveryInOver: number
  batterRuns: number
  extraRuns: number
  extraType: string | null
  isLegalDelivery: boolean
  batter: { name: string } | null
  bowler: { name: string } | null
  wicketType: string | null
  dismissedPlayer: { name: string } | null
  occurredAt: string
  scoreAfterDelivery: DeliveryScoreSnapshotDto | null
}
