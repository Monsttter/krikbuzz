import type { BallOutcome } from '@/lib/types'
import { cn } from '@/lib/utils'

const labels: Record<BallOutcome, string> = {
  '0': 'Dot ball',
  '1': '1 run',
  '2': '2 runs',
  '3': '3 runs',
  '4': 'Four',
  '6': 'Six',
  W: 'Wicket',
  wd: 'Wide',
  nb: 'No ball',
  lb: 'Leg bye',
}

export function ballLabel(outcome: BallOutcome) {
  return labels[outcome]
}

export function BallChip({ outcome, size = 'md', className }: { outcome: BallOutcome; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const display = outcome === '0' ? '•' : outcome
  return (
    <span
      role="img"
      aria-label={labels[outcome]}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-mono font-semibold tabular-nums',
        size === 'sm' && 'size-6 text-[10px]',
        size === 'md' && 'size-8 text-xs',
        size === 'lg' && 'size-10 text-sm',
        outcome === '6' && 'bg-primary text-primary-foreground',
        outcome === '4' && 'bg-success text-primary-foreground',
        outcome === 'W' && 'bg-destructive text-primary-foreground',
        (outcome === 'wd' || outcome === 'nb' || outcome === 'lb') && 'border border-dashed border-muted-foreground/40 text-muted-foreground',
        outcome === '0' && 'bg-elevated text-muted-foreground',
        ['1', '2', '3'].includes(outcome) && 'bg-elevated text-foreground ring-1 ring-border',
        className,
      )}
    >
      {display}
    </span>
  )
}
