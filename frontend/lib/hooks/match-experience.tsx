'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, apiRequest, assertMatchDto, isRecord } from '@/lib/api/client'
import type { BallPage, MatchBallDto, MatchDto } from '@/lib/api/types'
import { applyBallSnapshot, sequenceDecision, shouldOpenLiveFeed, snapshotIsCurrent } from '@/lib/api/mapping'
import { subscribeMatchFeed } from '@/lib/realtime/match-feed'

export type FeedState = 'connecting' | 'live' | 'reconnecting' | 'disconnected' | 'offline' | 'completed'
interface MatchExperienceValue {
  match: MatchDto | null
  balls: MatchBallDto[]
  feedState: FeedState
  stale: boolean
  error: string | null
  refresh: () => Promise<void>
}
const MatchExperienceContext = createContext<MatchExperienceValue | null>(null)

function isBallPage(value: unknown): value is BallPage {
  return isRecord(value) && typeof value.matchId === 'string' && Array.isArray(value.balls) &&
    Number.isSafeInteger(value.nextSince) && typeof value.hasMore === 'boolean' && value.balls.every((ball) =>
      isRecord(ball) && Number.isSafeInteger(ball.sequence) && Number.isSafeInteger(ball.inningsNumber) &&
      Number.isSafeInteger(ball.overNumber) && Number.isSafeInteger(ball.deliveryInOver) && typeof ball.occurredAt === 'string')
}

function mergeBalls(existing: MatchBallDto[], incoming: MatchBallDto[]): MatchBallDto[] {
  const bySequence = new Map(existing.map((ball) => [ball.sequence, ball]))
  for (const ball of incoming) bySequence.set(ball.sequence, ball)
  return [...bySequence.values()].sort((a, b) => a.sequence - b.sequence).slice(-40)
}

export function MatchExperienceProvider({ matchKey, children }: { matchKey: string; children: ReactNode }) {
  const [match, setMatch] = useState<MatchDto | null>(null)
  const [balls, setBalls] = useState<MatchBallDto[]>([])
  const [feedState, setFeedState] = useState<FeedState>('connecting')
  const [stale, setStale] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const appliedSequence = useRef(0)
  const currentMatch = useRef<MatchDto | null>(null)
  const refreshLock = useRef(false)
  const activeMatchKey = useRef(matchKey)
  activeMatchKey.current = matchKey

  const refresh = useCallback(async () => {
    if (refreshLock.current) return
    refreshLock.current = true
    try {
      const snapshot = await apiRequest<MatchDto>(`/api/matches/${encodeURIComponent(matchKey)}`)
      assertMatchDto(snapshot)
      if (activeMatchKey.current !== matchKey) return
      if (!snapshotIsCurrent(snapshot.lastSequence, appliedSequence.current)) return
      let cursor = appliedSequence.current
      while (cursor < snapshot.lastSequence) {
        const page = await apiRequest<BallPage>(`/api/matches/${encodeURIComponent(matchKey)}/balls?since=${cursor}&limit=500`)
        if (activeMatchKey.current !== matchKey) return
        if (page.matchId !== matchKey || !Array.isArray(page.balls) || page.balls.length === 0) {
          setStale(true); setError('Delivery replay is incomplete; keeping the last verified score.'); return
        }
        let madeProgress = false
        for (const ball of page.balls) {
          if (ball.sequence <= appliedSequence.current) { cursor = Math.max(cursor, ball.sequence); continue }
          if (ball.sequence !== appliedSequence.current + 1) { setStale(true); setError('A delivery sequence gap was detected; reconnecting from the last applied event.'); return }
          appliedSequence.current = ball.sequence
          cursor = ball.sequence
          madeProgress = true
          setBalls((current) => mergeBalls(current, [ball]))
          const advanced = currentMatch.current ? applyBallSnapshot(currentMatch.current, ball) : null
          if (advanced) { currentMatch.current = advanced; setMatch(advanced) }
        }
        if (!madeProgress && cursor < snapshot.lastSequence) { setStale(true); setError('Delivery replay made no progress; keeping the last verified score.'); return }
        if (!page.hasMore && cursor < snapshot.lastSequence) { setStale(true); setError('Delivery history ended before the latest match snapshot.'); return }
      }
      if (appliedSequence.current > snapshot.lastSequence) return
      appliedSequence.current = snapshot.lastSequence
      currentMatch.current = snapshot
      setMatch(snapshot)
      setStale(false)
      setError(null)
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      setStale(true)
      setError(cause instanceof Error ? cause.message : 'Could not refresh this match.')
    } finally { refreshLock.current = false }
  }, [matchKey])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    activeMatchKey.current = matchKey
    setMatch(null); currentMatch.current = null; appliedSequence.current = 0
    setBalls([]); setError(null); setStale(false); setFeedState('connecting')
    void (async () => {
      try {
        const snapshot = await apiRequest<MatchDto>(`/api/matches/${encodeURIComponent(matchKey)}`, controller.signal)
        assertMatchDto(snapshot)
        if (!active) return
        appliedSequence.current = snapshot.lastSequence
        currentMatch.current = snapshot
        setMatch(snapshot)
        const since = Math.max(0, snapshot.lastSequence - 39)
        const history = await apiRequest<BallPage>(`/api/matches/${encodeURIComponent(matchKey)}/balls?since=${since}&limit=40`, controller.signal)
        if (!isBallPage(history) || history.matchId !== matchKey) throw new ApiError('The backend returned an invalid delivery page.', 502)
        if (active) setBalls((current) => mergeBalls(current, history.balls))
      } catch (cause) {
        if (!active || (cause instanceof DOMException && cause.name === 'AbortError')) return
        if (currentMatch.current) setStale(true)
        setError(cause instanceof Error ? cause.message : 'Could not load this match.')
        setFeedState('disconnected')
      }
    })()
    return () => { active = false; controller.abort() }
  }, [matchKey])

  useEffect(() => {
    if (!match) return
    const timer = setInterval(() => { void refresh() }, 10_000)
    return () => clearInterval(timer)
  }, [match?.status, refresh])

  useEffect(() => {
    if (!match) return
    if (match.status === 'completed') { setFeedState('completed'); return }
    if (!shouldOpenLiveFeed(match.status)) { setFeedState('disconnected'); return }
    const unsubscribe = subscribeMatchFeed(matchKey, appliedSequence.current, (event) => {
      if (activeMatchKey.current !== matchKey) return
      if (event.type === 'state') {
        setFeedState(event.state)
        if (event.state === 'reconnecting' || event.state === 'offline') setStale(true)
        if (event.state === 'live') setStale(false)
        return
      }
      if (event.type !== 'ball') return
      if (currentMatch.current?.status !== 'live') return
      const decision = sequenceDecision(appliedSequence.current, event.sequence)
      if (decision === 'duplicate') return
      if (decision === 'gap') { setStale(true); return }
      appliedSequence.current = event.sequence
      setBalls((current) => mergeBalls(current, [event.ball]))
      const next = currentMatch.current ? applyBallSnapshot(currentMatch.current, event.ball) : null
      if (next) {
        currentMatch.current = next
        setMatch(next)
        const updatedInnings = next.innings.find((innings) => innings.number === event.ball.inningsNumber)
        if (updatedInnings?.isComplete) void refresh()
      } else {
        setStale(true)
        void refresh()
      }
    })
    return unsubscribe
  }, [matchKey, match?.status, match !== null, refresh])

  const value = useMemo(() => ({ match, balls, feedState, stale, error, refresh }), [match, balls, feedState, stale, error, refresh])
  return <MatchExperienceContext.Provider value={value}>{children}</MatchExperienceContext.Provider>
}

export function useMatchExperience(): MatchExperienceValue {
  const value = useContext(MatchExperienceContext)
  if (!value) throw new Error('useMatchExperience must be used within MatchExperienceProvider')
  return value
}
