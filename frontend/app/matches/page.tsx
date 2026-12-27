import type { Metadata } from 'next'
import { MatchesView } from '@/components/matches/matches-view'

export const metadata: Metadata = {
  title: 'Matches',
  description: 'Live cricket scores, upcoming fixtures and recent results.',
}

export default function MatchesPage() {
  return <MatchesView />
}
