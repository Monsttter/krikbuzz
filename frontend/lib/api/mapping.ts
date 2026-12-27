import type { FixtureTeam, MatchSummary } from '@/lib/types'
import type { InningsDto, MatchDto } from './types'
import type { MatchBallDto } from './types'

export type SequenceDecision = 'duplicate' | 'next' | 'gap'
export function snapshotIsCurrent(snapshotSequence: number, lastApplied: number): boolean {
  return snapshotSequence >= lastApplied
}

export function shouldOpenLiveFeed(status: string): boolean { return status === 'live' }

export function nextReconnectDelay(currentDelay: number): number { return Math.min(Math.max(1_000, currentDelay * 2), 15_000) }

export function sequenceDecision(lastApplied: number, incoming: number): SequenceDecision {
  if (incoming <= lastApplied) return 'duplicate'
  return incoming === lastApplied + 1 ? 'next' : 'gap'
}

export function applyBallSnapshot(match: MatchDto, ball: MatchBallDto): MatchDto | null {
  const score = ball.scoreAfterDelivery
  if (!score || ball.sequence <= match.lastSequence || !match.innings.some((innings) => innings.number === ball.inningsNumber)) return null
  return {
    ...match,
    lastSequence: ball.sequence,
    innings: match.innings.map((innings) => innings.number === ball.inningsNumber ? {
      ...innings, runs: score.runs, wickets: score.wickets, legalBalls: score.legalBalls,
      overs: oversFromLegalBalls(score.legalBalls), extras: score.extras,
      isComplete: innings.isComplete || score.wickets >= 10 ||
        (innings.oversLimit !== null && score.legalBalls >= innings.oversLimit * 6) ||
        (innings.targetRuns !== null && score.runs >= innings.targetRuns),
    } : innings),
  }
}

const FLAGS: Record<string, [string, string, string]> = {
  AUS: ['#012169', '#F8FAFC', '#E4002B'], IND: ['#FF9933', '#F8FAFC', '#138808'],
  ENG: ['#F8FAFC', '#CE1124', '#F8FAFC'], SA: ['#007A4D', '#FFB612', '#DE3831'],
  NZ: ['#012169', '#F8FAFC', '#C8102E'], PAK: ['#F8FAFC', '#01411C', '#01411C'],
  SL: ['#FFBE29', '#8D153A', '#00534E'], WI: ['#7B0041', '#FCD116', '#7B0041'],
}

export function oversFromLegalBalls(legalBalls: number): string {
  if (!Number.isSafeInteger(legalBalls) || legalBalls < 0) throw new RangeError('Legal balls must be a nonnegative safe integer')
  const value = legalBalls
  return `${Math.floor(value / 6)}.${value % 6}`
}

export function toFixtureTeam(team: MatchDto['teams'][number]): FixtureTeam {
  return { ...team, flag: FLAGS[team.code] ?? ['#334155', '#F8FAFC', '#64748B'] }
}

export function toMatchSummary(match: MatchDto): MatchSummary {
  const status = match.status === 'live' ? 'LIVE' : match.status === 'scheduled' ? 'UPCOMING' : match.status === 'postponed' ? 'POSTPONED' : match.status === 'abandoned' ? 'ABANDONED' : 'COMPLETED'
  const scores = match.innings.map((innings) => ({
    number: innings.number, teamCode: innings.battingTeamCode, runs: innings.runs, wickets: innings.wickets,
    overs: oversFromLegalBalls(innings.legalBalls), legalBalls: innings.legalBalls, isComplete: innings.isComplete,
    targetRuns: innings.targetRuns, oversLimit: innings.oversLimit,
  }))
  const active = match.innings.find((innings) => innings.number === match.activeInningsNumber)
  let situation: string | undefined
  if (active?.targetRuns !== null && active?.targetRuns !== undefined) {
    const required = active.targetRuns - active.runs
    const remaining = active.oversLimit === null ? null : Math.max(0, active.oversLimit * 6 - active.legalBalls)
    situation = remaining === null ? `${required} runs required` : `${required} runs required from ${remaining} balls`
  }
  return {
    id: match.id, competition: match.competition, matchLabel: match.matchLabel ?? match.format,
    format: match.format, venue: match.venue ?? 'Venue unavailable', city: match.city ?? '',
    status, startsAt: match.startsAt, teams: match.teams.map(toFixtureTeam) as [FixtureTeam, FixtureTeam],
    scores, situation, result: match.result ?? undefined, winnerCode: match.winnerTeamCode ?? undefined,
    isDemo: match.dataKind === 'simulated', isSample: false, dataKind: match.dataKind,
    lastSequence: match.lastSequence,
    simulatorMatchNumber: match.simulatorMatchNumber ?? null,
  }
}

function compareDateDescending(a: MatchSummary, b: MatchSummary): number {
  const parsedA = a.startsAt ? Date.parse(a.startsAt) : Number.NaN
  const parsedB = b.startsAt ? Date.parse(b.startsAt) : Number.NaN
  const aTime = Number.isFinite(parsedA) ? parsedA : Number.NEGATIVE_INFINITY
  const bTime = Number.isFinite(parsedB) ? parsedB : Number.NEGATIVE_INFINITY
  if (aTime !== bTime) return bTime - aTime
  return a.id.localeCompare(b.id)
}

export function orderMatchSummaries(status: MatchSummary['status'], list: MatchSummary[], currentMatchId?: string | null): MatchSummary[] {
  return [...list].sort((a, b) => {
    if (status === 'LIVE') {
      const current = Number(b.id === currentMatchId) - Number(a.id === currentMatchId)
      if (current !== 0) return current
      const aNumber = a.simulatorMatchNumber
      const bNumber = b.simulatorMatchNumber
      if (aNumber != null && bNumber != null && aNumber !== bNumber) return bNumber - aNumber
      return a.id.localeCompare(b.id)
    }
    if (status === 'UPCOMING') {
      const parsedA = a.startsAt ? Date.parse(a.startsAt) : Number.NaN
      const parsedB = b.startsAt ? Date.parse(b.startsAt) : Number.NaN
      const aTime = Number.isFinite(parsedA) ? parsedA : Number.POSITIVE_INFINITY
      const bTime = Number.isFinite(parsedB) ? parsedB : Number.POSITIVE_INFINITY
      return aTime - bTime || a.id.localeCompare(b.id)
    }
    if (status === 'COMPLETED') {
      const aNumber = a.dataKind === 'simulated' ? a.simulatorMatchNumber : null
      const bNumber = b.dataKind === 'simulated' ? b.simulatorMatchNumber : null
      if (aNumber != null && bNumber == null) return -1
      if (aNumber == null && bNumber != null) return 1
      if (aNumber != null && bNumber != null && aNumber !== bNumber) return bNumber - aNumber
      return compareDateDescending(a, b)
    }
    return a.id.localeCompare(b.id)
  })
}

export function applyBallToSummary(summary: MatchSummary, ball: MatchBallDto): MatchSummary | null {
  const score = ball.scoreAfterDelivery
  if (!score || ball.sequence <= (summary.lastSequence ?? 0)) return null
  const index = summary.scores.findIndex((innings) => innings.number === ball.inningsNumber)
  if (index < 0) return null
  const innings = summary.scores[index]
  const nextScores = [...summary.scores]
  nextScores[index] = {
    ...innings,
    runs: score.runs,
    wickets: score.wickets,
    legalBalls: score.legalBalls,
    overs: oversFromLegalBalls(score.legalBalls),
    isComplete: innings.isComplete || score.wickets >= 10 ||
      (innings.oversLimit != null && score.legalBalls >= innings.oversLimit * 6) ||
      (innings.targetRuns != null && score.runs >= innings.targetRuns),
  }
  const active = nextScores[index]
  let situation: string | undefined
  if (active.targetRuns != null) {
    const need = Math.max(0, active.targetRuns - active.runs)
    const ballsLeft = active.oversLimit == null || active.legalBalls == null ? null : Math.max(0, active.oversLimit * 6 - active.legalBalls)
    situation = ballsLeft === null ? `${need} runs required` : `${need} runs required from ${ballsLeft} balls`
  } else {
    situation = summary.situation
  }
  return { ...summary, scores: nextScores, situation, lastSequence: ball.sequence }
}

export function matchInnings(match: MatchDto, number: number): InningsDto | undefined {
  return match.innings.find((innings) => innings.number === number)
}
