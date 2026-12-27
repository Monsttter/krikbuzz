'use client'

import { motion } from 'framer-motion'
import type { OverGroup } from '@/lib/types'
import { cn } from '@/lib/utils'
import { BallChip } from '@/components/shared/ball-chip'

export function RecentDeliveries({ overs, className }: { overs: OverGroup[]; className?: string }) {
  const latestOver = overs[overs.length - 1]?.over
  let index = 0

  return (
    <div className={cn('border-t border-border bg-background/40 px-5 py-4', className)}>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-[11px] font-medium tracking-[0.14em] text-muted-foreground">RECENT DELIVERIES</h3>
        <div className="hidden items-center gap-3 text-[11px] text-muted-foreground sm:flex" aria-hidden="true">
          <Legend className="bg-success" label="Four" />
          <Legend className="bg-primary" label="Six" />
          <Legend className="bg-destructive" label="Wicket" />
        </div>
      </div>
      <ol className="scrollbar-none -mx-5 flex items-center gap-4 overflow-x-auto px-5" aria-label="Recent deliveries by over">
        {overs.map((group) => (
          <li key={group.over} className="flex shrink-0 items-center gap-3">
            <div className="flex flex-col items-start">
              <span className={cn('text-[10px] font-semibold tracking-wider', group.over === latestOver ? 'text-primary' : 'text-muted-foreground')}>
                OV {group.over}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{group.runs}r</span>
            </div>
            <ul className="flex items-center gap-1.5">
              {group.balls.map((ball, i) => {
                const delay = index++ * 0.03
                return (
                  <motion.li
                    key={`${group.over}-${i}-${ball}`}
                    initial={{ opacity: 0, scale: 0.6 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ delay, type: 'spring', stiffness: 400, damping: 24 }}
                  >
                    <BallChip outcome={ball} />
                  </motion.li>
                )
              })}
              {group.over === latestOver &&
                Array.from({ length: Math.max(0, 6 - group.balls.length) }).map((_, i) => (
                  <li key={`empty-${i}`} aria-hidden="true">
                    <span className="flex size-8 rounded-full border border-dashed border-border" />
                  </li>
                ))}
            </ul>
            {group.over !== latestOver && <span className="h-8 w-px bg-border" aria-hidden="true" />}
          </li>
        ))}
      </ol>
    </div>
  )
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={cn('size-2 rounded-full', className)} />
      {label}
    </span>
  )
}
