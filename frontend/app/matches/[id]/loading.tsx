export default function MatchLoading() {
  return (
    <div className="flex flex-col gap-4 md:gap-6" aria-busy="true" aria-label="Loading match">
      <div className="h-56 animate-pulse rounded-2xl border border-border bg-card" />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="h-48 animate-pulse rounded-2xl border border-border bg-card" />
        <div className="h-48 animate-pulse rounded-2xl border border-border bg-card" />
      </div>
    </div>
  )
}
