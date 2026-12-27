'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { AnimatePresence, motion } from 'framer-motion'
import { Radio, Search, SearchX, Sparkles, Trophy, User, X } from 'lucide-react'
import { useMatches } from '@/lib/hooks/use-matches'
import { flattenSearchResults, searchGlobalCricket, type GlobalSearchResult } from '@/lib/search'
import { cn } from '@/lib/utils'
import { LiveBadge } from '@/components/shared/live-badge'
import { SampleDataBadge } from '@/components/shared/sample-badge'

export function GlobalSearch() {
  const router = useRouter()
  const { data } = useMatches()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState<number>(-1)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const grouped = useMemo(() => searchGlobalCricket(query, data?.matches), [query, data?.matches])
  const flatResults = useMemo(() => flattenSearchResults(grouped), [grouped])
  const trimmed = query.trim()
  const hasAnyResult = flatResults.length > 0
  // Explicit Ask AI item sits at index flatResults.length when a query is typed
  const totalSelectable = flatResults.length + (trimmed ? 1 : 0)

  useEffect(() => {
    setActiveIndex(-1)
  }, [query])

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  function openSearch() {
    setOpen(true)
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  function closeSearch() {
    setOpen(false)
    setActiveIndex(-1)
  }

  function navigateTo(href: string) {
    router.push(href)
    setQuery('')
    closeSearch()
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeSearch()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (totalSelectable === 0) return
      setActiveIndex((prev) => (prev + 1) % totalSelectable)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (totalSelectable === 0) return
      setActiveIndex((prev) => (prev <= 0 ? totalSelectable - 1 : prev - 1))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      // Only navigate to an explicit search result; never auto-invoke Ask AI on Enter unless explicitly highlighted.
      if (activeIndex >= 0 && activeIndex < flatResults.length) {
        navigateTo(flatResults[activeIndex].href)
        return
      }
      if (activeIndex === flatResults.length && trimmed) {
        navigateTo(`/ask?q=${encodeURIComponent(trimmed)}`)
        return
      }
      if (flatResults.length > 0) {
        navigateTo(flatResults[0].href)
      }
    }
  }

  const indexOf = (item: GlobalSearchResult) => flatResults.findIndex((r) => r.id === item.id)

  return (
    <div ref={containerRef} className="relative">
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="search-open"
            initial={{ opacity: 0, width: 0 }}
            animate={{ opacity: 1, width: 'auto' }}
            exit={{ opacity: 0, width: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-x-0 top-0 z-50 flex h-14 items-center gap-2 border-b border-border bg-background px-4 md:static md:h-auto md:border-b-0 md:bg-transparent md:px-0"
          >
            <div className="flex flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 focus-within:border-primary/60 md:w-80">
              <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <label htmlFor="global-search" className="sr-only">
                Search matches, teams, players, or competitions
              </label>
              <input
                id="global-search"
                ref={inputRef}
                role="combobox"
                aria-expanded={open}
                aria-controls="global-search-listbox"
                aria-autocomplete="list"
                aria-activedescendant={
                  activeIndex >= 0 && activeIndex < flatResults.length
                    ? flatResults[activeIndex].id
                    : activeIndex === flatResults.length && trimmed
                      ? 'global-search-ask-ai'
                      : undefined
                }
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Search matches, teams, players…"
                autoComplete="off"
                className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('')
                    inputRef.current?.focus()
                  }}
                  aria-label="Clear search"
                  className="flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={closeSearch}
              aria-label="Close search"
              className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-elevated hover:text-foreground"
            >
              <X className="size-4" />
            </button>

            <div
              id="global-search-listbox"
              role="listbox"
              aria-label="Search results"
              className="fixed inset-x-3 top-15 z-50 max-h-[70dvh] overflow-y-auto rounded-xl border border-border bg-popover p-2 shadow-xl md:absolute md:inset-x-auto md:right-0 md:top-[calc(100%+0.5rem)] md:w-[26rem]"
            >
              {!trimmed && (
                <p className="px-2.5 pb-1.5 pt-1 text-[10px] font-semibold tracking-[0.14em] text-muted-foreground">
                  QUICK JUMP · MATCHES
                </p>
              )}

              {hasAnyResult ? (
                <div className="flex flex-col gap-2">
                  {grouped.matches.length > 0 && (
                    <section aria-label="Matches">
                      {trimmed && (
                        <p className="px-2.5 pb-1 pt-1 text-[10px] font-semibold tracking-[0.14em] text-muted-foreground">
                          MATCHES
                        </p>
                      )}
                      {grouped.matches.map((item) => {
                        const idx = indexOf(item)
                        const active = idx === activeIndex
                        return (
                          <button
                            key={item.id}
                            id={item.id}
                            role="option"
                            type="button"
                            aria-selected={active}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => navigateTo(item.href)}
                            className={cn(
                              'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                              active ? 'bg-elevated text-foreground' : 'hover:bg-elevated/70',
                            )}
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium">{item.title}</p>
                              <p className="truncate text-xs text-muted-foreground">{item.subtitle}</p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {item.isDemo && <span className="inline-flex items-center gap-0.5 rounded bg-primary px-1 py-0.5 text-[9px] font-semibold text-primary-foreground"><Radio className="size-2.5" aria-hidden="true" />SIM</span>}
                              {item.status === 'LIVE' && <LiveBadge />}
                              {!item.isDemo && item.status === 'SAMPLE' && <SampleDataBadge />}
                              {item.status === 'UPCOMING' && (
                                <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold tracking-wider text-primary">
                                  UPCOMING
                                </span>
                              )}
                              {item.status === 'COMPLETED' && (
                                <span className="rounded-full border border-border bg-elevated px-2 py-0.5 text-[10px] font-semibold tracking-wider text-muted-foreground">
                                  RESULT
                                </span>
                              )}
                            </div>
                          </button>
                        )
                      })}
                    </section>
                  )}

                  {grouped.teams.length > 0 && (
                    <section aria-label="Teams">
                      <p className="px-2.5 pb-1 pt-1 text-[10px] font-semibold tracking-[0.14em] text-muted-foreground">
                        TEAMS
                      </p>
                      {grouped.teams.map((item) => {
                        const idx = indexOf(item)
                        const active = idx === activeIndex
                        return (
                          <button
                            key={item.id}
                            id={item.id}
                            role="option"
                            type="button"
                            aria-selected={active}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => navigateTo(item.href)}
                            className={cn(
                              'flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                              active ? 'bg-elevated text-foreground' : 'hover:bg-elevated/70',
                            )}
                          >
                            <span className="flex h-7 w-9 shrink-0 flex-col overflow-hidden rounded border border-border bg-card">
                              <span className="flex flex-1 items-center justify-center font-mono text-[9px] font-semibold">
                                {item.code}
                              </span>
                              <span className="flex h-1 w-full">
                                {item.flag.map((c, i) => (
                                  <span key={i} className="flex-1" style={{ backgroundColor: c }} />
                                ))}
                              </span>
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium">{item.title}</p>
                              <p className="truncate text-xs text-muted-foreground">{item.subtitle}</p>
                            </div>
                          </button>
                        )
                      })}
                    </section>
                  )}

                  {grouped.players.length > 0 && (
                    <section aria-label="Players">
                      <p className="px-2.5 pb-1 pt-1 text-[10px] font-semibold tracking-[0.14em] text-muted-foreground">
                        PLAYERS
                      </p>
                      {grouped.players.map((item) => {
                        const idx = indexOf(item)
                        const active = idx === activeIndex
                        return (
                          <button
                            key={item.id}
                            id={item.id}
                            role="option"
                            type="button"
                            aria-selected={active}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => navigateTo(item.href)}
                            className={cn(
                              'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                              active ? 'bg-elevated text-foreground' : 'hover:bg-elevated/70',
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              <User className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-medium">{item.title}</span>
                                <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>
                              </span>
                            </span>
                            {item.isSample && <SampleDataBadge className="shrink-0" />}
                          </button>
                        )
                      })}
                    </section>
                  )}

                  {grouped.competitions.length > 0 && (
                    <section aria-label="Competitions">
                      <p className="px-2.5 pb-1 pt-1 text-[10px] font-semibold tracking-[0.14em] text-muted-foreground">
                        COMPETITIONS
                      </p>
                      {grouped.competitions.map((item) => {
                        const idx = indexOf(item)
                        const active = idx === activeIndex
                        return (
                          <button
                            key={item.id}
                            id={item.id}
                            role="option"
                            type="button"
                            aria-selected={active}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => navigateTo(item.href)}
                            className={cn(
                              'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors',
                              active ? 'bg-elevated text-foreground' : 'hover:bg-elevated/70',
                            )}
                          >
                            <Trophy className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">{item.title}</span>
                              <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>
                            </span>
                          </button>
                        )
                      })}
                    </section>
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
                  <SearchX className="size-5 text-muted-foreground" aria-hidden="true" />
                  <p className="text-sm font-medium">No matches, teams, players, or competitions found</p>
                  <p className="text-xs text-muted-foreground">Try searching a team code (e.g. IND, ENG), player name, or series.</p>
                </div>
              )}

              {trimmed && (
                <div className="mt-2 border-t border-border pt-2">
                  <button
                    id="global-search-ask-ai"
                    role="option"
                    type="button"
                    aria-selected={activeIndex === flatResults.length}
                    onMouseEnter={() => setActiveIndex(flatResults.length)}
                    onClick={() => navigateTo(`/ask?q=${encodeURIComponent(trimmed)}`)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                      activeIndex === flatResults.length
                        ? 'bg-primary/15 text-foreground'
                        : 'text-muted-foreground hover:bg-elevated hover:text-foreground',
                    )}
                  >
                    <Sparkles className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    <span className="min-w-0 truncate">
                      Ask the Match about <span className="font-medium text-foreground">“{trimmed}”</span>
                    </span>
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        ) : (
          <button
            key="search-btn"
            type="button"
            onClick={openSearch}
            aria-label="Search matches, teams, players, and competitions"
            className="flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
          >
            <Search className="size-4" />
          </button>
        )}
      </AnimatePresence>
    </div>
  )
}
