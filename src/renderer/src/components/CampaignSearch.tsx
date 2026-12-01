import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import {
  MAX_SEARCH_RESULTS,
  MIN_SEARCH_QUERY_LENGTH,
  groupCampaignSearchResults,
  resolveCampaignSearchEscape,
  searchCampaignBounded,
  type CampaignSearchResult,
} from '@/lib/campaignSearch'
import { cn } from '@/lib/utils'
import type { Campaign } from '@/lib/types'
import { SidebarSection } from './SidebarSection'

interface CampaignSearchProps {
  campaign: Campaign | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
  focusRequestId: number
  onSelectResult: (result: CampaignSearchResult) => void
}

/**
 * Compact active-campaign search panel with Ctrl+F shortcut and keyboard navigation.
 * Selectively adapted from Elettrico's campaign search contribution
 * (`elettrico/feature/general-controls-and-mixer`, commit `d957bda`).
 */
export function CampaignSearch({
  campaign,
  open,
  onOpenChange,
  focusRequestId,
  onSelectResult,
}: CampaignSearchProps): React.JSX.Element {
  const campaignId = campaign?.id ?? null
  const [queryState, setQueryState] = useState<{ campaignId: string | null; value: string }>({
    campaignId,
    value: '',
  })
  const query = queryState.campaignId === campaignId ? queryState.value : ''

  function setQuery(value: string): void {
    setQueryState({ campaignId, value })
  }

  const inputRef = useRef<HTMLInputElement>(null)
  const optionRefs = useRef(new Map<string, HTMLButtonElement>())
  const listboxId = useId()
  const isMac = window.api.platform === 'darwin'
  const shortcutHint = isMac ? '⌘F' : 'Ctrl+F'

  const searchResponse = useMemo(
    () =>
      campaign
        ? searchCampaignBounded(campaign, query, MAX_SEARCH_RESULTS)
        : { results: [], totalMatches: 0, truncated: false },
    [campaign, query],
  )
  const { results, totalMatches, truncated } = searchResponse

  const queryLength = query.trim().length
  const canSearch = queryLength >= MIN_SEARCH_QUERY_LENGTH
  const groupedResults = useMemo(() => groupCampaignSearchResults(results), [results])

  const resultsKey = `${campaignId ?? ''}\0${query}`
  const [highlightState, setHighlightState] = useState<{ key: string; index: number }>({
    key: resultsKey,
    index: 0,
  })
  const highlightedIndex =
    results.length === 0
      ? -1
      : highlightState.key === resultsKey
        ? Math.min(Math.max(highlightState.index, 0), results.length - 1)
        : 0

  function setHighlightedIndex(index: number): void {
    setHighlightState({ key: resultsKey, index })
  }

  const activeResult = highlightedIndex >= 0 ? results[highlightedIndex] : undefined
  const activeOptionId = activeResult ? `${listboxId}-opt-${activeResult.id}` : undefined

  // Focus and select query whenever Ctrl+F triggers or the user opens the section.
  useEffect(() => {
    if (!open || focusRequestId === 0) return
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [open, focusRequestId])

  // Keep keyboard-highlighted result scrolled into view inside the bounded list.
  useEffect(() => {
    if (!activeResult) return
    optionRefs.current.get(activeResult.id)?.scrollIntoView({ block: 'nearest' })
  }, [activeResult])

  function handleSelect(result: CampaignSearchResult): void {
    onSelectResult(result)
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowDown') {
      if (results.length === 0) return
      event.preventDefault()
      setHighlightedIndex((highlightedIndex + 1) % results.length)
      return
    }
    if (event.key === 'ArrowUp') {
      if (results.length === 0) return
      event.preventDefault()
      setHighlightedIndex(highlightedIndex <= 0 ? results.length - 1 : highlightedIndex - 1)
      return
    }
    if (event.key === 'Enter') {
      if (results.length === 0) return
      event.preventDefault()
      const target = activeResult ?? results[0]
      if (target) handleSelect(target)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      const action = resolveCampaignSearchEscape(query)
      if (action === 'clear') {
        setQuery('')
      } else {
        inputRef.current?.blur()
        onOpenChange(false)
      }
    }
  }

  function handleSectionKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      const action = resolveCampaignSearchEscape(query)
      if (action === 'clear') {
        setQuery('')
        inputRef.current?.focus()
      } else {
        onOpenChange(false)
      }
    }
  }

  const indexById = useMemo(() => {
    const map = new Map<string, number>()
    results.forEach((item, index) => map.set(item.id, index))
    return map
  }, [results])

  return (
    <div data-campaign-search onKeyDown={handleSectionKeyDown}>
      <SidebarSection
        title="Search campaign"
        open={open}
        onToggle={() => {
          const next = !open
          onOpenChange(next)
          if (next) {
            requestAnimationFrame(() => inputRef.current?.focus())
          }
        }}
        trailing={
          <kbd className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] font-normal text-text-tertiary">
            {shortcutHint}
          </kbd>
        }
        className="border-y border-border-subtle"
        contentClassName="gap-2 px-3 pb-3"
      >
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-text-tertiary" />
          <Input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Search active campaign"
            aria-expanded={open && results.length > 0}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={campaign ? `Search ${campaign.name}` : 'Select a campaign first'}
            disabled={!campaign}
            className="h-8 pr-8 pl-8 text-[12px]"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
              className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-text-tertiary hover:bg-surface-3 hover:text-text-primary"
              aria-label="Clear search"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        {queryLength > 0 && !canSearch && (
          <p className="px-2 py-2 text-center text-[11px] text-text-tertiary" aria-live="polite">
            Type at least {String(MIN_SEARCH_QUERY_LENGTH)} characters to search.
          </p>
        )}

        {canSearch && results.length === 0 && (
          <p className="px-2 py-2 text-center text-[11px] text-text-tertiary" aria-live="polite">
            No matches in this campaign.
          </p>
        )}

        {results.length > 0 && (
          <div className="flex flex-col gap-1">
            <div
              id={listboxId}
              role="listbox"
              aria-label="Campaign search results"
              className="max-h-56 overflow-y-auto rounded-md border border-border-subtle bg-surface-2 py-1"
            >
              {groupedResults.map((group) => {
                const groupLabelId = `${listboxId}-group-${group.kind}`
                return (
                  <div
                    key={group.kind}
                    role="group"
                    aria-labelledby={groupLabelId}
                    className="py-0.5"
                  >
                    <p
                      id={groupLabelId}
                      className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-text-tertiary"
                    >
                      {group.kind} ({String(group.results.length)})
                    </p>
                    {group.results.map((result) => {
                      const flatIndex = indexById.get(result.id) ?? -1
                      const isHighlighted = flatIndex === highlightedIndex
                      const optionId = `${listboxId}-opt-${result.id}`
                      const tooltipText = result.fullPath
                        ? `${result.title} — ${result.detail ? `${result.detail} — ` : ''}${result.fullPath}`
                        : result.detail
                          ? `${result.title} — ${result.detail}`
                          : result.title

                      return (
                        <button
                          key={result.id}
                          id={optionId}
                          ref={(element) => {
                            if (element) optionRefs.current.set(result.id, element)
                            else optionRefs.current.delete(result.id)
                          }}
                          type="button"
                          role="option"
                          aria-selected={isHighlighted}
                          title={tooltipText}
                          onMouseEnter={() => {
                            if (flatIndex >= 0) setHighlightedIndex(flatIndex)
                          }}
                          onClick={() => handleSelect(result)}
                          className={cn(
                            'flex w-full flex-col gap-0.5 px-2.5 py-1.5 text-left transition-colors',
                            isHighlighted ? 'bg-surface-3' : 'hover:bg-surface-3',
                          )}
                        >
                          <span className="truncate text-[12px] text-text-primary">
                            {result.title}
                          </span>
                          {result.detail && (
                            <span className="line-clamp-2 break-words text-[10px] leading-snug text-text-secondary">
                              {result.detail}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )
              })}
            </div>
            {truncated && (
              <p className="px-1 text-center text-[10px] text-text-tertiary" aria-live="polite">
                Showing first {String(results.length)} of {String(totalMatches)} matches — refine
                search
              </p>
            )}
          </div>
        )}
      </SidebarSection>
    </div>
  )
}
