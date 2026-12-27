import type { Metadata } from 'next'
import { GlobalFanZone } from '@/components/fan-zone/fan-zone-screen'

export const metadata: Metadata = { title: 'Fan Zone', description: 'Join the current match conversation.' }

export default function FanZonePage() { return <GlobalFanZone /> }
