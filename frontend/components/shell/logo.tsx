import Link from 'next/link'
import { cn } from '@/lib/utils'

export function Logo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <Link
      href="/matches"
      className={cn('flex items-center gap-2.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4', className)}
      aria-label="Krikbuzz Live home"
    >
      <span className="relative flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <span className="font-mono text-sm font-bold tracking-tighter">KB</span>
        <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-background bg-success" />
      </span>
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="text-sm font-semibold tracking-[0.18em] text-foreground">KRIKBUZZ</span>
          <span className="mt-1 text-[10px] font-medium tracking-[0.32em] text-primary">LIVE</span>
        </span>
      )}
    </Link>
  )
}
