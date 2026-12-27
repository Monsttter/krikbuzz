import type { MatchDto } from './match-api'

export interface AskInningsFact {
  number: number
  battingTeamCode: string
  battingTeamName: string
  bowlingTeamCode: string
  runs: number
  wickets: number
  legalBalls: number
  overs: string
  targetRuns: number | null
  oversLimit: number | null
  isComplete: boolean
  runsRequired: number | null
  legalBallsRemaining: number | null
  currentRunRate: number | null
  requiredRunRate: number | null
}

export interface AskMatchContextDto {
  matchKey: string
  dataKind: MatchDto['dataKind']
  status: MatchDto['status']
  format: MatchDto['format']
  matchLabel: string | null
  activeInningsNumber: number | null
  teams: Array<{ code: string; name: string }>
  venue: string | null
  result: string | null
  innings: AskInningsFact[]
  recentDeliveries: Array<{
    sequence: number
    inningsNumber: number
    overNumber: number
    deliveryInOver: number
    batter: string | null
    bowler: string | null
    batterRuns: number
    extraRuns: number
    extraType: string | null
    wicketType: string | null
    isLegalDelivery: boolean
    occurredAt: string
    score: { runs: number; wickets: number; legalBalls: number } | null
  }>
  deliveryHistory: { count: number; completeness: 'none' | 'partial' | 'complete' }
  playerStatisticsAvailable: false
  asOf: { deliverySequence: number; snapshotAt: string }
}
