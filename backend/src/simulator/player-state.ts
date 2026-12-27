import type { DeliveryInput } from '../services/delivery-scoring'

export interface SimulatorPlayerState {
  striker_id: string
  non_striker_id: string
  current_bowler_id: string
  next_batter_number: number
  next_bowler_number: number
  dismissed_player_ids: string[]
  reduced_fidelity: boolean
  consecutive_illegal: number
}

export function advanceSimulatorPlayerState(
  state: SimulatorPlayerState,
  delivery: Pick<DeliveryInput, 'batterRuns' | 'extraRuns' | 'extraType' | 'isLegalDelivery' | 'wicketType'>,
  innings: { wickets: number; legalBalls: number },
  batters: string[],
  bowlers: string[],
): SimulatorPlayerState {
  let striker = state.striker_id
  let nonStriker = state.non_striker_id
  let nextBatterNumber = state.next_batter_number
  let nextBowlerNumber = state.next_bowler_number
  let currentBowler = state.current_bowler_id
  const dismissed = [...(state.dismissed_player_ids ?? [])]
  if (delivery.wicketType) {
    dismissed.push(striker)
    if (innings.wickets + 1 < 10) {
      const nextBatter = batters[nextBatterNumber - 1]
      if (!nextBatter) throw new Error('Simulated batting lineup is exhausted')
      striker = nextBatter
      nextBatterNumber += 1
    }
  } else {
    const crossingRuns = delivery.batterRuns + (delivery.extraType === 'wide' ? 0 : delivery.extraRuns)
    if (crossingRuns % 2 === 1) [striker, nonStriker] = [nonStriker, striker]
  }
  const legalBallsAfter = innings.legalBalls + (delivery.isLegalDelivery ? 1 : 0)
  if (delivery.isLegalDelivery && legalBallsAfter > 0 && legalBallsAfter % 6 === 0) {
    [striker, nonStriker] = [nonStriker, striker]
    if (bowlers.length) {
      currentBowler = bowlers[(nextBowlerNumber - 1) % bowlers.length]
      nextBowlerNumber = (nextBowlerNumber % 11) + 1
    }
  }
  return { ...state, striker_id: striker, non_striker_id: nonStriker, current_bowler_id: currentBowler,
    next_batter_number: nextBatterNumber, next_bowler_number: nextBowlerNumber,
    consecutive_illegal: delivery.isLegalDelivery ? 0 : state.consecutive_illegal + 1,
    dismissed_player_ids: dismissed }
}
