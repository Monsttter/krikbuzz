import Link from 'next/link'
import { ArrowLeft, SearchX } from 'lucide-react'
import { Panel } from '@/components/shared/panel'

export default function MatchNotFound() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center py-12">
      <Panel className="flex w-full flex-col items-center gap-3 px-6 py-14 text-center">
        <span className="flex size-12 items-center justify-center rounded-xl bg-elevated text-muted-foreground">
          <SearchX className="size-5" aria-hidden="true" />
        </span>
        <h1 className="text-xl font-semibold">Match not found</h1>
        <p className="max-w-sm text-sm leading-relaxed text-muted-foreground text-pretty">
          We couldn’t find a backend match with that ID. Browse the current match list and try again.
        </p>
        <div className="mt-2 flex flex-wrap justify-center gap-3">
          <Link
            href="/matches"
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            All matches
          </Link>
        </div>
      </Panel>
    </div>
  )
}
