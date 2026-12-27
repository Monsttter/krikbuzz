import { LayoutGrid, MessagesSquare, Sparkles, Target, Trophy, type LucideIcon } from 'lucide-react'

export interface NavItem {
  href: string
  label: string
  shortLabel: string
  icon: LucideIcon
  liveCount?: number
}

export const navItems: NavItem[] = [
  { href: '/matches', label: 'Matches', shortLabel: 'Matches', icon: LayoutGrid },
  { href: '/predictions', label: 'Predictions', shortLabel: 'Predict', icon: Target },
  { href: '/leaderboard', label: 'Leaderboard', shortLabel: 'Ranks', icon: Trophy },
  { href: '/fan-zone', label: 'Fan Zone', shortLabel: 'Fans', icon: MessagesSquare },
  { href: '/ask', label: 'Ask the Match', shortLabel: 'Ask AI', icon: Sparkles },
]

export function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`)
}
