'use client'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export function NotificationsMenu({ children }: { children: React.ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label="Notifications"
        className="relative flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
      >
        {children}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-0 border border-border p-0 ring-0">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <p className="text-sm font-semibold">Notifications</p>
          <span className="text-xs text-muted-foreground">Backend feature pending</span>
        </div>
        <p className="px-4 py-5 text-sm text-muted-foreground">No persisted notifications are available yet.</p>
      </PopoverContent>
    </Popover>
  )
}
