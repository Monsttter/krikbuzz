import type { FixtureTeam } from '@/lib/types'
import { cn } from '@/lib/utils'

export function TeamFlag({ team, size = 'md', className }: { team: FixtureTeam; size?: 'md' | 'lg'; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative flex shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-elevated',
        size === 'lg' ? 'h-10 w-14' : 'h-8 w-11',
        className,
      )}
    >
      <span
        className={cn(
          'flex flex-1 items-center justify-center font-mono font-semibold tracking-wider text-foreground',
          size === 'lg' ? 'text-sm' : 'text-[11px]',
        )}
      >
        {team.code}
      </span>
      <span className="flex h-1 w-full">
        {team.flag.map((color, i) => (
          <span key={i} className="flex-1" style={{ backgroundColor: color }} />
        ))}
      </span>
    </span>
  )
}
