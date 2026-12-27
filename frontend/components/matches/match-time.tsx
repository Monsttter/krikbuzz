'use client'

import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'

const COUNTDOWN_WINDOW = 48 * 60 * 60 * 1000

function useNow(intervalMs: number) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}

export function formatMatchDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}

export function formatMatchTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

export function MatchDateTime({ iso, className }: { iso: string | null; className?: string }) {
  if (!iso) return <span className={className}>Start time unavailable</span>
  return (
    <time dateTime={iso} className={className} suppressHydrationWarning>
      {formatMatchDate(iso)} · {formatMatchTime(iso)}
    </time>
  )
}

function pad(n: number) {
  return n.toString().padStart(2, '0')
}

export function shouldShowCountdown(iso: string, now = Date.now()) {
  const diff = new Date(iso).getTime() - now
  return diff > 0 && diff <= COUNTDOWN_WINDOW
}

export function Countdown({ iso, className }: { iso: string; className?: string }) {
  const now = useNow(1000)
  if (now === null) return <span className={cn('font-mono tabular-nums', className)}>--:--:--</span>

  const diff = new Date(iso).getTime() - now
  if (diff <= 0) return <span className={cn('font-mono text-primary', className)}>Starting soon</span>

  const totalSeconds = Math.floor(diff / 1000)
  const days = Math.floor(totalSeconds / 86400)
  const hours = Math.floor((totalSeconds % 86400) / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const label = days > 0 ? `${days}d ${pad(hours)}h ${pad(minutes)}m` : `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`

  return (
    <span className={cn('font-mono tabular-nums', className)} role="timer" aria-label={`Starts in ${label}`}>
      {label}
    </span>
  )
}

export function UpcomingSchedule({ iso }: { iso: string }) {
  const now = useNow(1000)
  const showCountdown = now !== null && shouldShowCountdown(iso, now)

  if (now === null) {
    return (
      <div className="flex w-full items-center justify-between gap-2">
        <span className="text-muted-foreground">Scheduled</span>
        <MatchDateTime iso={iso} className="font-mono text-xs" />
      </div>
    )
  }

  return (
    <div className="flex w-full items-center justify-between gap-2">
      <span className="text-muted-foreground">{showCountdown ? 'Starts in' : 'Scheduled'}</span>
      {showCountdown ? (
        <Countdown iso={iso} className="text-primary" />
      ) : (
        <MatchDateTime iso={iso} className="font-mono text-xs" />
      )}
    </div>
  )
}
