import type { MatchRouteParams } from '@/lib/match-route'
import { MatchExperienceProvider } from '@/lib/hooks/match-experience'
import { MatchRouteFrame } from '@/components/match/match-route-frame'

export const dynamic = 'force-dynamic'

export default async function MatchLayout({
  children,
  params,
}: MatchRouteParams & { children: React.ReactNode }) {
  const { id } = await params
  return (
    <MatchExperienceProvider key={id} matchKey={id}><MatchRouteFrame>{children}</MatchRouteFrame></MatchExperienceProvider>
  )
}
