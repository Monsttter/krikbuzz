import type { Metadata } from 'next'
import { MatchFanZone } from '@/components/fan-zone/fan-zone-screen'

export const metadata: Metadata = { title: 'Fan Zone', description: 'Read and join this match conversation.' }

export default async function MatchFanZonePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <MatchFanZone matchKey={id} />
}
