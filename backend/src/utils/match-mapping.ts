import type { CommentaryDto, InningsDto } from '../types/match-api'

export function formatOvers(legalBalls: number): string {
  const overs = Math.floor(legalBalls / 6)
  const remainder = legalBalls % 6
  return remainder === 0 ? String(overs) : `${overs}.${remainder}`
}

export function mapInnings(row: Record<string, unknown>): InningsDto {
  const legalBalls = Number(row.legal_balls_bowled)
  return {
    number: Number(row.innings_number),
    battingTeamCode: String(row.batting_team_code),
    bowlingTeamCode: String(row.bowling_team_code),
    runs: Number(row.runs),
    wickets: Number(row.wickets),
    legalBalls,
    overs: formatOvers(legalBalls),
    targetRuns: row.target_runs === null ? null : Number(row.target_runs),
    oversLimit: row.overs_limit === null ? null : Number(row.overs_limit),
    isComplete: Boolean(row.is_complete),
    extras: {
      wides: row.extras_wides === null ? null : Number(row.extras_wides),
      noBalls: row.extras_no_balls === null ? null : Number(row.extras_no_balls),
      byes: row.extras_byes === null ? null : Number(row.extras_byes),
      legByes: row.extras_leg_byes === null ? null : Number(row.extras_leg_byes),
    },
  }
}

export function makeBallPage<T extends { sequence: number }>(rows: T[], since: number, limit: number, lastSequence: number) {
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index].sequence <= rows[index - 1].sequence) {
      throw new Error('Ball rows must be strictly ordered by sequence')
    }
  }
  const hasMore = rows.length > limit
  const balls = rows.slice(0, limit)
  return { balls, nextSince: balls.at(-1)?.sequence ?? since, hasMore, lastSequence }
}

export function makeCommentaryCursor(occurredAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ occurredAt, id }), 'utf8').toString('base64url')
}

export function parseCommentaryCursor(value: string): { occurredAt: string; id: string } | null {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    if (!decoded || typeof decoded !== 'object') return null
    const candidate = decoded as { occurredAt?: unknown; id?: unknown }
    if (typeof candidate.occurredAt !== 'string' || !Number.isFinite(Date.parse(candidate.occurredAt))) return null
    if (typeof candidate.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate.id)) return null
    return { occurredAt: candidate.occurredAt, id: candidate.id }
  } catch {
    return null
  }
}

export function mapCommentaryDeliveryPosition(row: {
  delivery_sequence: unknown
  innings_number: unknown
  over_number: unknown
  delivery_in_over: unknown
  batter_name?: unknown
  bowler_name?: unknown
}): CommentaryDto['delivery'] {
  if (row.delivery_sequence === null || row.delivery_sequence === undefined) return null
  const inningsNumber = Number(row.innings_number)
  const overNumber = Number(row.over_number)
  const attempt = Number(row.delivery_in_over)
  if (![inningsNumber, overNumber, attempt].every((value) => Number.isSafeInteger(value) && value > 0)) return null
  return { inningsNumber, notation: `${overNumber}.${attempt}`, attempt,
    batter: typeof row.batter_name === 'string' ? row.batter_name : null,
    bowler: typeof row.bowler_name === 'string' ? row.bowler_name : null }
}
