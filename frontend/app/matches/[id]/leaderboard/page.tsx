import type { MatchRouteParams } from '@/lib/match-route'
import { MatchLeaderboard } from '@/components/leaderboard/match-leaderboard'

export default async function MatchLeaderboardPage({ params }: MatchRouteParams) {
  const { id } = await params
  return <MatchLeaderboard matchKey={id} />
}
