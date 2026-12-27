'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, MessagesSquare, SendHorizontal, ShieldCheck } from 'lucide-react'
import { useAuth } from '@/lib/auth/auth-provider'
import { apiRequest, assertMatchDto } from '@/lib/api/client'
import { submitChat } from '@/lib/api/chat'
import type { MatchDto } from '@/lib/api/types'
import { useChat } from '@/lib/hooks/use-chat'
import { latestChatCursor } from '@/lib/realtime/chat-state'
import { canSubmitChat, createChatAttempt, mapChatSubmitFailure, type ChatAttempt } from '@/lib/realtime/chat-submission'
import { useSimulatorStatus } from '@/lib/hooks/use-matches'

function stamp(value: string): string {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'Time unavailable'
}

function FanZoneRoom({ matchKey }: { matchKey: string }) {
  const { user, loading: authLoading } = useAuth()
  const chat = useChat(matchKey, user?.id ?? null)
  const [match, setMatch] = useState<MatchDto | null>(null)
  const matchRef = useRef(match)
  matchRef.current = match
  const [matchError, setMatchError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [retryable, setRetryable] = useState(false)
  const [retryAfter, setRetryAfter] = useState<string | null>(null)
  const [newMessages, setNewMessages] = useState(false)
  const listRef = useRef<HTMLOListElement>(null)
  const nearBottom = useRef(true)
  const lastCount = useRef(0)
  const idempotency = useRef<ChatAttempt | null>(null)
  const submissionAbort = useRef<AbortController | null>(null)
  const accountKey = user?.id ?? 'guest'

  useEffect(() => {
    let active = true
    let loadingMatch = false
    let controller: AbortController | null = null
    setMatch(null); setMatchError(null)
    const loadMatch = async () => {
      if (loadingMatch) return
      loadingMatch = true
      const request = new AbortController()
      controller = request
      try {
        const value = await apiRequest<unknown>(`/api/matches/${encodeURIComponent(matchKey)}`, request.signal)
        assertMatchDto(value)
        if (active) { setMatch(value); setMatchError(null) }
      } catch (error) {
        if (active && !(error instanceof DOMException && error.name === 'AbortError')) setMatchError(error instanceof Error ? error.message : 'Match details unavailable.')
      } finally { if (controller === request) controller = null; loadingMatch = false }
    }
    void loadMatch()
    const timer = setInterval(() => { if (matchRef.current?.status === 'live') void loadMatch() }, 10_000)
    return () => { active = false; clearInterval(timer); controller?.abort() }
  }, [matchKey])

  useEffect(() => {
    setDraft(''); setSubmitError(null); setRetryable(false); idempotency.current = null
    submissionAbort.current?.abort(); submissionAbort.current = null; setSending(false)
  }, [matchKey, accountKey])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    if (lastCount.current === 0 || nearBottom.current) {
      list.scrollTop = list.scrollHeight
      setNewMessages(false)
    } else if (chat.messages.length > lastCount.current) setNewMessages(true)
    lastCount.current = chat.messages.length
  }, [chat.messages.length])

  useEffect(() => {
    const pending = idempotency.current
    if (!pending || !user) return
    const observed = chat.messages.some((message) => BigInt(message.sequence) > BigInt(pending.afterSequence) &&
      message.text === pending.text && message.author.displayName === user.displayName)
    if (!observed) return
    idempotency.current = null
    submissionAbort.current?.abort()
    submissionAbort.current = null
    setSending(false); setRetryable(false); setSubmitError(null)
    setDraft((value) => value.trim() === pending.text ? '' : value)
  }, [chat.messages, user])

  const send = useCallback(async (reuse = false) => {
    const text = draft.trim()
    if (!canSubmitChat(user?.id ?? null, authLoading, text, sending)) return
    const current = createChatAttempt(text, latestChatCursor(chat.messages) ?? '0', idempotency.current, reuse)
    idempotency.current = current
    const controller = new AbortController()
    submissionAbort.current = controller
    setSending(true); setSubmitError('Sending for moderation…'); setRetryable(false); setRetryAfter(null)
    try {
      const result = await submitChat(matchKey, { idempotencyKey: current.key, text }, controller.signal)
      if (submissionAbort.current !== controller) return
      chat.addAuthoritative(result.message)
      setDraft((value) => value.trim() === text ? '' : value)
      setSubmitError(null); setRetryable(false); setRetryAfter(null); idempotency.current = null
    } catch (cause) {
      if (controller.signal.aborted) return
      const failure = mapChatSubmitFailure(cause)
      setSubmitError(failure.message); setRetryable(failure.retryable); setRetryAfter(failure.retryAfter)
      if (failure.clearKey) idempotency.current = null
    } finally { if (submissionAbort.current === controller) { submissionAbort.current = null; setSending(false) } }
  }, [chat, draft, matchKey, sending, user])

  const title = match ? `${match.teams[0].name} vs ${match.teams[1].name}` : matchKey
  const connectionLabel = chat.connection === 'live' ? 'Connected' : chat.connection === 'connecting' ? 'Connecting…'
    : chat.connection === 'reconnecting' ? 'Reconnecting…' : chat.connection === 'offline' ? 'Offline' : 'Disconnected'
  const listOlder = async () => {
    const list = listRef.current
    const oldHeight = list?.scrollHeight ?? 0
    const oldTop = list?.scrollTop ?? 0
    await chat.loadOlder()
    requestAnimationFrame(() => { if (list) list.scrollTop = oldTop + list.scrollHeight - oldHeight })
  }

  return <div className="mx-auto w-full max-w-4xl space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <Link href={`/matches/${encodeURIComponent(matchKey)}`} className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3" /> Match centre</Link>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Fan Zone</h1>
        <p className="mt-1 truncate text-sm text-muted-foreground">{title}{match?.matchLabel ? ` · ${match.matchLabel}` : ''}</p>
      </div>
      {match && <div className="flex items-center gap-2">
        {match.dataKind === 'simulated' && <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">Simulated match</span>}
        <span className="rounded-full border border-border bg-card px-2.5 py-1 text-xs capitalize text-muted-foreground">{match.status}</span>
      </div>}
    </div>
    {matchError && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm">{matchError}</p>}
    {chat.error && <p role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-3 text-sm text-muted-foreground">Chat history is temporarily unavailable. {chat.error}<button onClick={() => void chat.refresh()} className="font-semibold text-primary hover:underline">Retry history</button></p>}
    <section aria-label="Fan chat" className="flex h-[calc(100dvh-16rem)] min-h-[440px] flex-col rounded-2xl border border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
        <span className="flex min-w-0 items-center gap-2 truncate text-sm font-medium"><MessagesSquare className="size-4 text-primary" /> {title}</span>
        <span aria-label={`Chat connection: ${connectionLabel}`} className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"><span className={`size-2 rounded-full ${chat.connection === 'live' ? 'bg-success' : 'bg-amber-400'}`} />{connectionLabel}</span>
      </div>
      {chat.hasOlder && <div className="border-b border-border p-2 text-center"><button disabled={chat.loadingOlder} onClick={() => void listOlder()} className="text-xs font-medium text-primary disabled:opacity-50">{chat.loadingOlder ? 'Loading…' : 'Load older messages'}</button></div>}
      <ol ref={listRef} onScroll={(event) => { const list = event.currentTarget; nearBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 100; if (nearBottom.current) setNewMessages(false) }} className="relative flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-5" aria-live="polite">
        {chat.loading ? <li className="text-center text-sm text-muted-foreground">Loading persisted messages…</li> : null}
        {!chat.loading && chat.messages.length === 0 ? <li className="m-auto py-8 text-center text-sm text-muted-foreground">No approved messages yet. Start the conversation.</li> : null}
        {chat.messages.map((message) => <li key={message.id} className="flex gap-3">
          <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated text-xs font-semibold text-primary">{message.author.displayName.trim().split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase() || 'F'}</span>
          <div className="flex max-w-[85%] flex-col gap-1"><span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span className="font-medium text-foreground">{message.author.displayName}</span><time dateTime={message.createdAt}>{stamp(message.createdAt)}</time></span><p className="whitespace-pre-wrap break-words rounded-2xl rounded-tl-sm bg-elevated px-3.5 py-2 text-sm leading-relaxed">{message.text}</p></div>
        </li>)}
        {newMessages && <li className="sticky bottom-1 mx-auto"><button onClick={() => { const list = listRef.current; if (list) list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' }); setNewMessages(false) }} className="rounded-full border border-primary/40 bg-background px-3 py-1 text-xs text-primary">New messages ↓</button></li>}
      </ol>
      <form onSubmit={(event) => { event.preventDefault(); void send(false) }} className="border-t border-border p-3 sm:p-4">
        {!user && !authLoading && <p className="mb-2 text-xs text-muted-foreground"><Link className="font-semibold text-primary hover:underline" href="/login">Sign in</Link> to send messages. Public chat is readable without an account.</p>}
        {submitError && <p role="status" className="mb-2 text-xs text-muted-foreground">{submitError}{retryAfter ? ` Retry-After: ${retryAfter}.` : ''}</p>}
        <div className="flex items-end gap-2">
          <label className="sr-only" htmlFor="fan-zone-message">Message</label>
          <textarea id="fan-zone-message" value={draft} onChange={(event) => { setDraft(event.target.value); if (idempotency.current?.text !== event.target.value.trim()) idempotency.current = null }} maxLength={560} rows={2} disabled={!user || authLoading || sending} placeholder={user ? 'Share your thoughts on the match…' : 'Sign in to join the conversation'} className="max-h-32 min-h-11 flex-1 resize-y rounded-xl border border-border bg-background px-3 py-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-primary disabled:opacity-60" />
          <button type="submit" aria-label="Send message" disabled={!canSubmitChat(user?.id ?? null, authLoading, draft, sending)} className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"><SendHorizontal className="size-4" /></button>
        </div>
        <div className="mt-1 flex items-center justify-between text-[11px] text-muted-foreground"><span><ShieldCheck className="mr-1 inline size-3 text-success" />Messages are moderated before publishing.</span><span>{[...draft].length}/280</span></div>
        {retryable && <button type="button" onClick={() => void send(true)} disabled={sending || !user} className="mt-2 text-xs font-semibold text-primary hover:underline">Retry the same submission</button>}
      </form>
    </section>
  </div>
}

export function GlobalFanZone() {
  const status = useSimulatorStatus(10_000)
  const matchKey = status.data?.currentMatchId
  if (status.isLoading) return <div className="mx-auto max-w-4xl rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">Finding the current simulator match…</div>
  if (status.error || !matchKey) return <div className="mx-auto max-w-4xl rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">The current simulator match is unavailable. <Link href="/matches" className="text-primary hover:underline">Browse matches</Link></div>
  return <FanZoneRoom key={matchKey} matchKey={matchKey} />
}

export function MatchFanZone({ matchKey }: { matchKey: string }) { return <FanZoneRoom key={matchKey} matchKey={matchKey} /> }
