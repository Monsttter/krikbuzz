import type { Metadata } from 'next'
import { LeaderboardTable } from '@/components/leaderboard/leaderboard-table'
import { PageHeading } from '@/components/shared/panel'

export const metadata: Metadata = { title: 'Leaderboard', description: 'Verified prediction standings.' }

export default function LeaderboardPage() {
  return <div className="mx-auto flex max-w-5xl flex-col gap-6"><PageHeading title="Global leaderboard" description="Competition ranks and points from settled predictions." /><LeaderboardTable /></div>
}
