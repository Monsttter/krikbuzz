'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { apiRequest, ApiError, assertMatchDto } from '@/lib/api/client'
import type { AskMatchResponse, MatchDto } from '@/lib/api/types'
import { useAuth } from '@/lib/auth/auth-provider'
import { useSimulatorStatus } from '@/lib/hooks/use-matches'
import { askTargetMatchKey } from '@/lib/realtime/ask-state'

type Turn = { id: string; question: string; answer?: AskMatchResponse }
const examples = ['What is the current score?', 'How many runs are needed?', 'What is the required run rate?', 'Are player statistics available?']

export function BackendAsk({ fixedMatchKey }: { fixedMatchKey?: string }) {
  const auth = useAuth()
  const simulator = useSimulatorStatus(fixedMatchKey ? 0 : 10_000)
  const [fixed, setFixed] = useState<MatchDto | null>(null)
  const [draft, setDraft] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const requestScope = useRef(0)
  const selectedMatchKey = askTargetMatchKey(fixedMatchKey, simulator.data?.currentMatchId)
  useEffect(() => {
    setFixed(null)
    if (!selectedMatchKey) return
    const controller = new AbortController()
    void apiRequest<MatchDto>(`/api/matches/${encodeURIComponent(selectedMatchKey)}`, controller.signal).then((value) => { assertMatchDto(value); setFixed(value) }).catch((cause) => { if (!(cause instanceof DOMException && cause.name === 'AbortError')) setError('Could not load this match.') })
    return () => controller.abort()
  }, [selectedMatchKey])
  const match = fixed
  const matchKey = match?.id ?? null
  useEffect(() => { requestScope.current += 1; setTurns([]); setError(null); setDraft(''); setPending(false) }, [matchKey, auth.user?.id])
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }) }, [turns, pending])
  const title = match ? `${match.teams[0].name} vs ${match.teams[1].name}` : 'Ask the current match'

  async function submit(value = draft) {
    const question = value.trim()
    if (!matchKey || !question || pending || !auth.user) return
    setPending(true); setDraft(''); setError(null)
    const id = crypto.randomUUID()
    const scope = requestScope.current
    setTurns((current) => [...current, { id, question }])
    try {
      const answer = await apiRequest<AskMatchResponse>(`/api/matches/${encodeURIComponent(matchKey)}/ask`, undefined, { method: 'POST', body: JSON.stringify({ question }) })
      if (scope !== requestScope.current) return
      if (answer.matchKey !== matchKey || !['ai', 'deterministic'].includes(answer.source) || typeof answer.answer !== 'string') throw new ApiError('The backend returned an invalid answer.', 502)
      setTurns((current) => current.map((turn) => turn.id === id ? { ...turn, answer } : turn))
    } catch (cause) {
      if (scope !== requestScope.current) return
      const message = cause instanceof ApiError && cause.status === 401 ? 'Your session expired. Sign in again to ask about this match.' :
        cause instanceof ApiError && cause.status === 429 ? `You have reached the Ask limit. Try again in ${cause.retryAfter ?? 'a little while'}.` :
          cause instanceof ApiError && cause.status === 503 ? 'Match-grounded AI is temporarily unavailable. Stored facts remain available on the match pages.' :
            cause instanceof Error ? cause.message : 'Could not answer. Try again.'
      setError(message)
      setTurns((current) => current.filter((turn) => turn.id !== id))
      setDraft(question)
    } finally { if (scope === requestScope.current) setPending(false) }
  }

  return <section className="mx-auto flex min-h-[min(720px,calc(100dvh-9rem))] max-w-4xl flex-col rounded-2xl border border-border bg-card">
    <header className="border-b border-border p-5"><p className="text-xs tracking-widest text-muted-foreground">GROUNDED MATCH ASSISTANT</p><h1 className="mt-1 text-xl font-semibold">{title}</h1><p className="mt-1 text-sm text-muted-foreground">{match ? `${match.competition} · ${match.format} · ${match.dataKind === 'simulated' ? 'Simulated data' : 'Genuine data'} · answers use persisted match facts` : fixedMatchKey ? 'Loading selected match…' : 'Finding the current simulator match…'}</p></header>
    <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6" aria-live="polite">
      {!auth.loading && !auth.user && <div className="rounded-xl border border-border p-4 text-sm">Sign in to ask questions about a match. <Link href="/login" className="text-primary underline">Sign in</Link></div>}
      {match && turns.length === 0 && <div><p className="mb-3 text-sm text-muted-foreground">Try a match-grounded question. Suggestions fill the composer; they are not sent automatically.</p><div className="flex flex-wrap gap-2">{examples.map((question) => <button key={question} disabled={pending || !auth.user} onClick={() => setDraft(question)} className="rounded-full border border-border px-3 py-2 text-xs hover:border-primary disabled:opacity-50">{question}</button>)}</div></div>}
      {turns.map((turn) => <article key={turn.id} className="space-y-2"><p className="ml-auto max-w-[90%] rounded-xl bg-elevated p-3 text-sm">{turn.question}</p>{turn.answer && <div className="max-w-[90%] rounded-xl border border-border p-3 text-sm"><p>{turn.answer.answer}</p><p className="mt-2 text-xs text-muted-foreground">{turn.answer.source === 'ai' ? 'AI answer' : 'Server-calculated answer'} · {turn.answer.dataKind} · seq {turn.answer.asOf.deliverySequence} · {new Date(turn.answer.asOf.snapshotAt).toLocaleTimeString()}</p></div>}</article>)}
      {pending && <p className="text-sm text-muted-foreground">Checking persisted match facts…</p>}{error && <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}<div ref={bottom} />
    </div>
    <form className="flex gap-2 border-t border-border p-4" onSubmit={(event) => { event.preventDefault(); void submit() }}><input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={160} disabled={!match || pending || !auth.user} placeholder={auth.user ? 'Ask one question about this match…' : 'Sign in to ask'} className="min-w-0 flex-1 rounded-xl border border-border bg-background px-4 py-3 text-sm outline-none focus-visible:border-primary"/><button type="submit" disabled={!draft.trim() || pending || !match || !auth.user} className="rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50">{pending ? '…' : 'Ask'}</button></form>
  </section>
}
