import { cn } from '@/lib/utils'

export function SampleDataBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md border border-dashed border-border px-1.5 py-0.5 text-[10px] font-medium tracking-wider text-muted-foreground',
        className,
      )}
    >
      SAMPLE DATA
    </span>
  )
}
