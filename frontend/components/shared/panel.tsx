import { cn } from '@/lib/utils'

export function Panel({ className, children, ...props }: React.ComponentProps<'section'>) {
  return (
    <section className={cn('rounded-2xl border border-border bg-card', className)} {...props}>
      {children}
    </section>
  )
}

export function PanelHeader({
  title,
  eyebrow,
  action,
  id,
  className,
}: {
  title: string
  eyebrow?: React.ReactNode
  action?: React.ReactNode
  id?: string
  className?: string
}) {
  return (
    <div className={cn('flex items-center justify-between gap-3 px-5 pt-5', className)}>
      <div className="flex min-w-0 flex-col gap-1">
        {eyebrow && <div className="text-[11px] font-medium tracking-[0.14em] text-muted-foreground">{eyebrow}</div>}
        <h2 id={id} className="text-base font-semibold text-balance">
          {title}
        </h2>
      </div>
      {action}
    </div>
  )
}

export function PageHeading({ title, description, children }: { title: string; description: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight text-balance md:text-3xl">{title}</h1>
        <p className="text-sm leading-relaxed text-muted-foreground text-pretty">{description}</p>
      </div>
      {children}
    </div>
  )
}
