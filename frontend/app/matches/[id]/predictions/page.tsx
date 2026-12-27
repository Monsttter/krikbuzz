import type { MatchRouteParams } from '@/lib/match-route'
import { MatchPredictionScreen } from '@/components/predictions/match-prediction-panel'

export default async function MatchPredictionsPage({ params }: MatchRouteParams) {
  const { id } = await params
  return <MatchPredictionScreen matchKey={id} />
}
