import { cn } from '@/lib/utils'

const tones = [
  'bg-elevated text-foreground',
  'bg-primary/15 text-primary',
  'bg-success/15 text-success',
  'bg-foreground/10 text-foreground',
]

function toneFor(seed: string) {
  let hash = 0
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return tones[hash % tones.length]
}

export function UserAvatar({
  initials,
  seed,
  size = 'md',
  className,
}: {
  initials: string
  seed?: string
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-semibold ring-1 ring-border',
        size === 'sm' && 'size-7 text-[10px]',
        size === 'md' && 'size-9 text-xs',
        size === 'lg' && 'size-12 text-sm',
        toneFor(seed ?? initials),
        className,
      )}
    >
      {initials}
    </span>
  )
}
