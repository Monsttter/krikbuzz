import type { CommentaryDeliveryFacts } from '../repositories/match.repository'
import type { OllamaInferenceProvider } from './ollama-chat-moderation'

export type CommentarySource = 'ai_assisted_template' | 'deterministic'
export interface GeneratedCommentary { text: string; source: CommentarySource; rawOutput: string | null; fallback: boolean }

type EventKind = 'wicket' | 'four' | 'six' | 'wide' | 'no_ball' | 'bye' | 'leg_bye' | 'runs' | 'dot'
function eventKind(f: CommentaryDeliveryFacts): EventKind {
  if (f.wicketType) return 'wicket'
  if (f.extraType === 'wide') return 'wide'
  if (f.extraType === 'no_ball') return 'no_ball'
  if (f.extraType === 'bye') return 'bye'
  if (f.extraType === 'leg_bye') return 'leg_bye'
  if (f.extraType) return 'runs'
  if (f.batterRuns === 4) return 'four'
  if (f.batterRuns === 6) return 'six'
  return f.batterRuns === 0 ? 'dot' : 'runs'
}

function scoreLine(f: CommentaryDeliveryFacts): string {
  return `Score ${f.runsAfter}/${f.wicketsAfter} after ${Math.floor(f.legalBallsAfter / 6)}.${f.legalBallsAfter % 6} overs.`
}

function render(f: CommentaryDeliveryFacts, style: 'neutral' | 'energetic'): string {
  const name = f.batter ?? 'The batting side'
  const kind = eventKind(f)
  const event = kind === 'wicket' ? `Wicket: ${f.wicketType!.replaceAll('_', ' ')}${f.dismissedPlayer ? `; ${f.dismissedPlayer} dismissed` : ''}.${f.batterRuns > 0 ? ` ${f.batterRuns} batter run${f.batterRuns === 1 ? '' : 's'} recorded.` : ''}${f.extraRuns > 0 ? ` ${f.extraRuns} extra run${f.extraRuns === 1 ? '' : 's'} recorded.` : ''}`
    : kind === 'four' ? `${style === 'energetic' ? 'FOUR!' : 'Four.'} ${name} scores 4 batter runs.`
      : kind === 'six' ? `${style === 'energetic' ? 'SIX!' : 'Six.'} ${name} scores 6 batter runs.`
        : kind === 'wide' ? `Wide: ${f.extraRuns} extra run${f.extraRuns === 1 ? '' : 's'}.`
          : kind === 'no_ball' ? `No-ball: ${f.extraRuns} extra run${f.extraRuns === 1 ? '' : 's'}${f.batterRuns ? ` and ${f.batterRuns} batter run${f.batterRuns === 1 ? '' : 's'}` : ''}.`
            : kind === 'bye' || kind === 'leg_bye' ? `${kind === 'bye' ? 'Byes' : 'Leg byes'}: ${f.extraRuns} extra run${f.extraRuns === 1 ? '' : 's'}.`
              : kind === 'dot' ? 'Dot ball.' : `${name} scores ${f.batterRuns} batter run${f.batterRuns === 1 ? '' : 's'}.`
  const completion = f.matchComplete ? ' Match complete.' : f.inningsComplete ? ' Innings complete.' : ''
  const chase = f.targetRuns === null ? '' : f.matchComplete && f.runsAfter >= f.targetRuns ? ` Target of ${f.targetRuns} reached.`
    : !f.inningsComplete && f.oversLimit !== null ? ` Target ${f.targetRuns}; ${Math.max(0, f.targetRuns - f.runsAfter)} runs required from ${Math.max(0, f.oversLimit * 6 - f.legalBallsAfter)} legal balls.` : ''
  return `${event} ${scoreLine(f)}${chase}${completion}`
}

export function deterministicCommentary(f: CommentaryDeliveryFacts): string { return render(f, 'neutral') }

export const COMMENTARY_SYSTEM_PROMPT = `Choose a presentation style for one persisted cricket delivery. Reply with exactly one digit: 0 for plain wording, or 1 for celebratory wording. Use 1 only for a four or six; use 0 for every other event. Examples: four -> 1; six -> 1; wicket -> 0; no-ball -> 0. Do not write commentary, calculate scores, or add facts. The server renders all wording and values.`

export async function generateCommentary(facts: CommentaryDeliveryFacts, provider: Pick<OllamaInferenceProvider, 'generate'> | null,
  signal: AbortSignal = new AbortController().signal): Promise<GeneratedCommentary> {
  const fallback = deterministicCommentary(facts)
  const kind = eventKind(facts)
  const allowed = kind === 'four' || kind === 'six' ? ['0', '1'] : ['0']
  if (!provider) return { text: fallback, source: 'deterministic', rawOutput: null, fallback: true }
  try {
    const result = await provider.generate({ system: COMMENTARY_SYSTEM_PROMPT,
      prompt: `Delivery event: ${kind}. Choose the style digit from the system rule.`,
      numPredict: 8, priority: 'background', signal })
    const selected = result.status === 'ok' ? result.response.trim() : ''
    if (allowed.includes(selected)) return { text: render(facts, selected === '1' ? 'energetic' : 'neutral'), source: 'ai_assisted_template', rawOutput: result.status === 'ok' ? result.response : null, fallback: false }
    return { text: fallback, source: 'deterministic', rawOutput: result.status === 'ok' ? result.response : null, fallback: true }
  } catch { return { text: fallback, source: 'deterministic', rawOutput: null, fallback: true }
  }
}
