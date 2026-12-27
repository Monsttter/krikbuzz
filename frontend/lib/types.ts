export type BallOutcome = '0' | '1' | '2' | '3' | '4' | '6' | 'W' | 'wd' | 'nb' | 'lb'

export interface Team {
  code: string
  name: string
  shortName: string
}

export interface Batter {
  id: string
  name: string
  runs: number
  balls: number
  fours: number
  sixes: number
  onStrike?: boolean
  notOut?: boolean
  dismissal?: string
}

export interface Bowler {
  id: string
  name: string
  overs: string
  maidens: number
  runs: number
  wickets: number
  current?: boolean
}

export interface Delivery {
  over: number
  ball: number
  outcome: BallOutcome
}

export interface OverGroup {
  over: number
  balls: BallOutcome[]
  runs: number
}

export interface FallOfWicket {
  wicket: number
  score: number
  over: string
  batter: string
}

export interface Extras {
  wides: number
  noBalls: number
  legByes: number
  byes: number
}

export interface Innings {
  team: Team
  runs: number
  wickets: number
  overs: string
  batters: Batter[]
  bowlers: Bowler[]
  extras: Extras
  fallOfWickets: FallOfWicket[]
  runsPerOver: number[]
  wicketOvers: number[]
}

export interface FirstInningsSummary {
  team: Team
  runs: number
  wickets: number
  overs: string
  topBatters: { name: string; runs: number; balls: number }[]
  topBowlers: { name: string; figures: string }[]
  runsPerOver?: number[]
}

export interface Partnership {
  batters: [string, string]
  runs: number
  balls: number
  wicket: number
}

export interface ScoringBreakdown {
  dots: number
  ones: number
  twos: number
  threes: number
  fours: number
  sixes: number
  extras: number
}

export interface Match {
  id: string
  competition: string
  venue: string
  status: 'LIVE' | 'UPCOMING' | 'COMPLETED'
  toss: string
  battingTeam: Team
  bowlingTeam: Team
  target: number
  totalOvers: number
  currentInnings: Innings
  firstInnings: FirstInningsSummary
  recentOvers: OverGroup[]
  partnerships: Partnership[]
  scoring: ScoringBreakdown
  winProbability: { batting: number; bowling: number }
  winProbabilityNote?: string
}

export type MatchStatus = 'LIVE' | 'UPCOMING' | 'COMPLETED' | 'POSTPONED' | 'ABANDONED' | 'SAMPLE'
export type MatchFormat = 'T20' | 'ODI' | 'Test'
export type MatchFilter = 'ALL' | 'LIVE' | 'UPCOMING' | 'COMPLETED'

export interface FixtureTeam extends Team {
  flag: [string, string, string]
}

export interface InningsScore {
  number?: number
  teamCode: string
  runs: number
  wickets: number
  overs: string
  legalBalls?: number
  isComplete?: boolean
  targetRuns?: number | null
  oversLimit?: number | null
}

export interface TeamPerformance {
  teamCode: string
  topBatters: { name: string; runs: number; balls: number }[]
  topBowlers: { name: string; figures: string }[]
}

export interface MatchSummary {
  id: string
  competition: string
  matchLabel: string
  format: MatchFormat
  venue: string
  city: string
  status: MatchStatus
  startsAt: string | null
  teams: [FixtureTeam, FixtureTeam]
  scores: InningsScore[]
  situation?: string
  result?: string
  winnerCode?: string
  isDemo: boolean
  isSample: boolean
  dataKind?: 'genuine' | 'simulated' | 'sample'
  lastSequence?: number
  simulatorMatchNumber?: number | null
  performances?: TeamPerformance[]
}

export interface MatchesResponse {
  matches: MatchSummary[]
  currentMatchId?: string | null
}

export interface CommentaryEntry {
  id: string
  over: string
  outcome: BallOutcome
  bowler: string
  batter: string
  text: string
  aiGenerated: boolean
  timestamp: string
}

export interface OverSummary {
  over: number
  runs: number
  score: string
  summary: string
}

export type CommentaryItem =
  | { type: 'ball'; entry: CommentaryEntry }
  | { type: 'over'; summary: OverSummary }

export interface PredictionOption {
  id: string
  label: string
  description: string
  fanShare: number
}

export interface FanPrediction {
  id: string
  user: string
  initials: string
  optionId: string
  timeAgo: string
}

export interface LeaderboardEntry {
  rank: number
  username: string
  initials: string
  points: number
  correct: number
  total: number
  streak: number
  isCurrentUser?: boolean
}

export interface ChatMessage {
  id: string
  user: string
  initials: string
  text: string
  timestamp: string
  badge?: 'Moderator' | 'Top Predictor' | 'Verified'
  isCurrentUser?: boolean
}

export interface AssistantMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: string
}

export interface MatchNotification {
  id: string
  title: string
  detail: string
  time: string
  kind: 'wicket' | 'boundary' | 'milestone' | 'prediction'
}
