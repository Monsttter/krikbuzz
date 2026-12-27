export type BackendMatchStatus = 'scheduled' | 'live' | 'completed' | 'abandoned' | 'postponed'
export type DataKind = 'genuine' | 'simulated'

export interface TeamDto { code: string; name: string; shortName: string }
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
  extras: { wides: number | null; noBalls: number | null; byes: number | null; legByes: number | null }
}
export interface MatchDto {
  id: string
  dataKind: DataKind
  status: BackendMatchStatus
  competition: string
  matchLabel: string | null
  format: 'T20' | 'ODI' | 'Test'
  venue: string | null
  city: string | null
  startsAt: string | null
  tossSummary: string | null
  totalOvers: number | null
  result: string | null
  winnerTeamCode: string | null
  simulatorMatchNumber?: number | null
  lastSequence: number
  activeInningsNumber: number | null
  teams: [TeamDto, TeamDto]
  innings: InningsDto[]
}
export interface MatchListResponse { matches: MatchDto[] }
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
export interface BallPage { matchId: string; since: number; balls: MatchBallDto[]; hasMore: boolean; nextSince: number }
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
export interface AskMatchResponse {
  matchKey: string
  answer: string
  source: 'deterministic' | 'ai'
  dataKind: DataKind
  asOf: { deliverySequence: number; snapshotAt: string }
}
export interface CommentaryPage { matchId: string; items: CommentaryDto[]; nextCursor: string | null; hasMore: boolean }
export interface ScorecardResponse { matchId: string; innings: Array<InningsDto & { detailAvailable: boolean }> }
export interface StatsDto {
  matchId: string
  innings: InningsDto[]
  deliveryHistory: { deliveryCount: number; completeness: 'none' | 'unknown' | 'complete' | 'partial' }
  analyticsAvailable: boolean
  runBreakdown: unknown | null
  runsPerOver: unknown | null
  partnerships: unknown | null
  winProbability: unknown | null
}
export interface SimulatorStatusDto {
  enabled: boolean
  serviceStatus: string
  currentMatchId: string | null
  matchStatus: BackendMatchStatus | null
  simulatorMatchNumber: number | null
}
export interface PublicUser { id: string; email: string; displayName: string; role: 'user' | 'admin'; createdAt: string }

export type PredictionBucket = '0-5' | '6-10' | '11+'
export type PredictionRoundStatus = 'open' | 'locked' | 'settled' | 'voided'
export type UserPredictionStatus = 'pending' | 'settled' | 'voided'
export type PredictionResult = 'exact' | 'adjacent' | 'incorrect'

export interface UserPredictionDto {
  bucket: PredictionBucket
  status: UserPredictionStatus
  roundStatus: PredictionRoundStatus
  result: PredictionResult | null
  awardedPoints: number | null
  createdAt: string
  settledAt: string | null
}
export interface PredictionOpportunityDto {
  innings: number
  over: number
  buckets: [PredictionBucket, PredictionBucket, PredictionBucket]
  status: PredictionRoundStatus
  existingPrediction: UserPredictionDto | null
  settlement: { actualRuns: number; actualBucket: PredictionBucket; settledAt: string | null } | null
}
export interface PredictionCurrentResponse {
  matchKey: string
  dataKind: DataKind
  opportunity: PredictionOpportunityDto | null
}
export interface SubmitPredictionRequest { innings: number; over: number; bucket: PredictionBucket }
export interface SubmitPredictionResponse {
  matchKey: string
  prediction: { innings: number; over: number; bucket: PredictionBucket; status: 'pending' }
}
export interface PredictionHistoryItem {
  matchKey: string
  innings: number
  over: number
  bucket: PredictionBucket
  status: UserPredictionStatus
  roundStatus: PredictionRoundStatus
  result: PredictionResult | null
  awardedPoints: number | null
  actualRuns: number | null
  actualBucket: PredictionBucket | null
  createdAt: string
  settledAt: string | null
}
export interface PredictionHistoryResponse { predictions: PredictionHistoryItem[]; limit: number; offset: number }
export interface LeaderboardEntryDto {
  rank: number
  displayName: string
  points: number
  settledPredictions: number
  exactPredictions: number
  adjacentPredictions: number
}
export interface LeaderboardResponse {
  scope: { type: 'global' } | { type: 'match'; matchKey: string }
  entries: LeaderboardEntryDto[]
  limit: number
  offset: number
}

export interface ChatMessageDto {
  id: string
  sequence: string
  text: string
  author: { displayName: string }
  createdAt: string
}
export interface ChatHistoryResponse {
  matchKey: string
  messages: ChatMessageDto[]
  pagination: { limit: number; after: string | null; before: string | null; direction: 'latest' | 'after' | 'before'; nextCursor: string | null; hasMore: boolean }
}
export interface SubmitChatRequest { idempotencyKey: string; text: string }
export interface SubmitChatResponse { matchKey: string; message: ChatMessageDto; duplicate: boolean }
