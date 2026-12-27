import { BackendAsk } from '@/components/ask/backend-ask'
export default async function MatchAskPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <BackendAsk fixedMatchKey={id} /> }
