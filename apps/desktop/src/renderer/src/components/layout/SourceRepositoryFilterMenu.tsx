import { ChevronDown, GitBranch, Search } from 'lucide-react'
import type React from 'react'
import { useId, useRef, useState } from 'react'
import { match, P } from 'ts-pattern'

import {
  FILTER_TRIGGER_ACTIVE_CLASS,
  FILTER_TRIGGER_CLASS,
  FILTER_TRIGGER_ICON_CLASS,
  FilterTriggerLabel,
} from '@/renderer/src/components/shared/FilterTriggerLabel'
import { Button } from '@/renderer/src/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/src/components/ui/dropdown-menu'
import { Input } from '@/renderer/src/components/ui/input'
import { cn } from '@/renderer/src/lib/utils'
import type { SourceFilterViewModel } from '@/renderer/src/redux/selectors'
import type {
  SourceFilterMode,
  SourceKey,
} from '@/renderer/src/redux/slices/uiSlice'
import { pluralize } from '@/renderer/src/utils/pluralize'
import { LOCAL_SOURCE_LABEL } from '@/shared/constants'

interface SourceRepositoryFilterMenuProps {
  sourceFilter: SourceFilterViewModel
  /** Disable + mute the trigger while the source-view Orphan toggle owns the list. */
  disabled: boolean
  onSelectShowAllRepos: (event: Event) => void
  onSelectAllRepos: (event: Event) => void
  onToggleSource: (source: SourceKey) => void
  onSourceFilterModeChange: (mode: SourceFilterMode) => void
  onKeepDropdownOpen: (event: Event) => void
}

/** The two modes of the repository filter, as radio rows with what each does to the ticked rows. */
const SOURCE_FILTER_MODE_OPTIONS = [
  { value: 'include', label: 'Include', hint: 'show only ticked' },
  { value: 'exclude', label: 'Exclude', hint: 'hide ticked' },
] as const satisfies readonly {
  value: SourceFilterMode
  label: string
  hint: string
}[]

/**
 * Label of the repository filter in a narrow toolbar. It stays `Repo` for one shown
 * repository, because the pill below the toolbar names it; the name here would only
 * cut the category beside it to three letters.
 * @param sourceFilter - Ticked sources and the mode; an exclusion already reads `1 excluded`.
 * @returns The short label, or undefined where the normal one is short enough.
 * @example getNarrowRepoLabel({ mode: 'include', selectedSources: [repositoryId('vercel-labs/skills')] }) // => 'Repo'
 */
function getNarrowRepoLabel({
  mode,
  selectedSources,
}: Pick<SourceFilterViewModel, 'mode' | 'selectedSources'>):
  'Repo' | undefined {
  // selectedSources is SourceKey[].
  return match(selectedSources)
    .returnType<'Repo' | undefined>()
    .with([], () => 'Repo')
    .with([P._, ...P.array()], (selectedSources) => {
      if (mode === 'exclude' || selectedSources.length > 1) return undefined
      return selectedSources[0] === LOCAL_SOURCE_LABEL ? undefined : 'Repo'
    })
    .exhaustive()
}

/**
 * Decides which keys of the open menu belong to the search field and which to its items.
 * Radix knows nothing of the field: it takes each letter for a jump to a row, its
 * arrow keys step from item to item, and it turns Tab off. So this runs before Radix
 * sees the key.
 * @param event - Key pressed anywhere in the open menu.
 * @param field - The search field, or null while the menu lists no sources.
 * @example onKeyDownCapture={(event) => handleMenuKeys(event, fieldRef.current)}
 */
function handleMenuKeys(
  event: React.KeyboardEvent<HTMLElement>,
  field: HTMLInputElement | null,
): void {
  if (!field) return
  const isInField = event.target === field
  // While Japanese text is being composed, each key belongs to the input method.
  if (event.nativeEvent.isComposing) {
    event.stopPropagation()
    return
  }
  // Text, and shortcuts such as ⌘V. On an item, Space ticks it instead.
  if (
    event.key === 'Backspace' ||
    (event.key.length === 1 && (isInField || event.key !== ' '))
  ) {
    event.stopPropagation()
    field.focus()
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return
  // Tab goes round the parts of the popup: mode and actions, field, rows.
  if (event.key === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    const parts = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        '[role="menu"], input',
      ),
    ]
    const part = parts.findIndex((each) => each.contains(event.target as Node))
    const nextPart = parts.at((part + (event.shiftKey ? -1 : 1)) % parts.length)
    const firstItem = nextPart?.querySelector<HTMLElement>(
      '[role^="menuitem"]:not([data-disabled])',
    )
    ;(firstItem ?? nextPart)?.focus()
    return
  }
  // The Enter that opened the menu can still be held down, and would flip a row.
  const isHeldEnter = event.key === 'Enter' && event.repeat
  const step = match(event.key)
    .with('ArrowDown', () => 1)
    .with('ArrowUp', () => -1)
    // On an item, Enter keeps its meaning.
    .with('Enter', () => (isInField ? 1 : 0))
    .otherwise(() => 0)
  if (step === 0 && !isHeldEnter) return
  event.preventDefault()
  event.stopPropagation()
  if (isHeldEnter) return
  const stops = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      '[role^="menuitem"], input',
    ),
  ]
  // `Select all repos` is off after its own click but keeps the focus, so look up
  // the place first and leave out what is off second.
  const place = stops.indexOf(event.target as HTMLElement)
  const nextStops =
    step > 0 ? stops.slice(place + 1) : stops.slice(0, place).reverse()
  nextStops.find((stop) => !stop.hasAttribute('data-disabled'))?.focus()
}

/**
 * Hosts the repository filter menu used by the Installed toolbar. The menu
 * never grows past the window: only the source rows scroll, so the mode, the two
 * actions and the search field stay in reach however many repositories there are.
 * @param props - Source view model plus menu item handlers from MainContent.
 * @returns Dropdown menu for picking the mode, showing all repos, selecting all, or toggling one source.
 * @example
 * <SourceRepositoryFilterMenu sourceFilter={sourceFilter} onToggleSource={toggleSource} />
 */
export const SourceRepositoryFilterMenu = function SourceRepositoryFilterMenu({
  sourceFilter,
  disabled,
  onSelectShowAllRepos,
  onSelectAllRepos,
  onToggleSource,
  onSourceFilterModeChange,
  onKeepDropdownOpen,
}: SourceRepositoryFilterMenuProps): React.ReactElement {
  const narrowLabel = getNarrowRepoLabel(sourceFilter)
  const labelId = useId()
  const fieldRef = useRef<HTMLInputElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const isPressInFieldRef = useRef(false)
  const [query, setQuery] = useState('')
  const text = query.trim()
  const matchingRows = sourceFilter.dropdownRows.filter(({ source }) =>
    source.toLowerCase().includes(text.toLowerCase()),
  )
  const changeQuery = (nextQuery: string): void => {
    setQuery(nextQuery)
    // Rows that were scrolled would hide the first match.
    rowsRef.current?.scrollTo({ top: 0 })
  }

  return (
    // Emptied on opening and not on closing: the rows must not change while the menu fades out.
    <DropdownMenu onOpenChange={(open) => open && setQuery('')}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-haspopup="dialog"
          // While disabled (orphan mode), the narrowing is paused — announce
          // the pause rather than claiming a filter that isn't running, and
          // drop the active-filter tint for the same reason the pills hide.
          // disabled is boolean.
          aria-label={match(disabled)
            .with(
              true,
              () =>
                `${sourceFilter.triggerLabel}. Filter by source repository (paused while viewing orphans)`,
            )
            .with(false, () => sourceFilter.triggerAriaLabel)
            .exhaustive()}
          className={cn(
            FILTER_TRIGGER_CLASS,
            'max-w-44',
            sourceFilter.selectedSources.length === 0 && 'shrink-0',
            // `Repo` cannot truncate, so the category beside it gives way.
            narrowLabel !== undefined && '@max-compact/toolbar:shrink-0',
            sourceFilter.selectedSources.length > 0 &&
              !disabled &&
              FILTER_TRIGGER_ACTIVE_CLASS,
          )}
        >
          <GitBranch aria-hidden className={FILTER_TRIGGER_ICON_CLASS} />
          <FilterTriggerLabel
            label={sourceFilter.triggerLabel}
            shortLabel={narrowLabel}
          />
          <ChevronDown aria-hidden className="size-3!" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        // A menu must not hold a text field, so the two lists of items are the menus.
        role="dialog"
        aria-orientation={undefined}
        aria-labelledby={labelId}
        align="end"
        collisionPadding={8}
        onKeyDownCapture={(event) => handleMenuKeys(event, fieldRef.current)}
        // Radix focuses the popup itself when the pointer leaves an item, also when the
        // item moves away below a mouse at rest. From there it would go to an item.
        onFocus={(event) => {
          if (event.target !== event.currentTarget || !fieldRef.current) return
          event.preventDefault()
          fieldRef.current.focus()
        }}
        // Radix clicks the item below the pointer on release, wherever the press began.
        // A selection of text that ends over a row must not tick the row.
        onPointerDownCapture={(event) => {
          isPressInFieldRef.current = event.target === fieldRef.current
        }}
        onPointerUpCapture={(event) => {
          if (isPressInFieldRef.current) event.stopPropagation()
        }}
        onEscapeKeyDown={(event) => {
          // With text in the field, the first Escape empties it.
          if (query === '') return
          event.preventDefault()
          changeQuery('')
          fieldRef.current?.focus()
        }}
        className="flex max-h-(--radix-dropdown-menu-content-available-height) w-72 flex-col"
      >
        <DropdownMenuLabel id={labelId}>Source repository</DropdownMenuLabel>
        {
          // sourceFilter.dropdownRows is SourceFilterRow[].
          match(sourceFilter.dropdownRows)
            .with([], () => (
              <div role="menu" aria-labelledby={labelId}>
                <DropdownMenuItem disabled>
                  No source repositories
                </DropdownMenuItem>
              </div>
            ))
            .with([P._, ...P.array()], () => (
              <>
                <div
                  role="menu"
                  aria-label="Mode and actions"
                  className="shrink-0"
                >
                  <DropdownMenuRadioGroup
                    value={sourceFilter.mode}
                    // Radix types this callback as `(value: string) => void`. The
                    // cast is sound because Radix only echoes the value of an item
                    // below, each drawn from {@link SOURCE_FILTER_MODE_OPTIONS}.
                    onValueChange={(value) =>
                      onSourceFilterModeChange(value as SourceFilterMode)
                    }
                  >
                    {SOURCE_FILTER_MODE_OPTIONS.map((option) => (
                      <DropdownMenuRadioItem
                        key={option.value}
                        value={option.value}
                        onSelect={onKeepDropdownOpen}
                        className="gap-2"
                      >
                        {option.label}
                        <span className="ml-auto text-xs text-muted-foreground in-data-highlighted:text-accent-foreground">
                          {option.hint}
                        </span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator className="shrink-0" />
                  <DropdownMenuItem
                    disabled={sourceFilter.selectedSources.length === 0}
                    onSelect={onSelectShowAllRepos}
                  >
                    Show all repos
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={sourceFilter.isSelectAllDisabled}
                    onSelect={onSelectAllRepos}
                  >
                    Select all repos
                  </DropdownMenuItem>
                </div>
                <DropdownMenuSeparator className="shrink-0" />
                <div className="relative shrink-0 p-1">
                  <Search
                    aria-hidden
                    className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    ref={fieldRef}
                    type="search"
                    autoFocus
                    autoComplete="off"
                    aria-label="Search repositories"
                    placeholder="Search repos"
                    value={query}
                    onChange={(event) => changeQuery(event.target.value)}
                    className="h-8 pl-7 text-sm"
                  />
                </div>
                {/* Always there, because screen readers read only what changes inside. */}
                <div role="status">
                  {matchingRows.length === 0 && (
                    <p className="truncate px-2 py-1.5 text-sm text-muted-foreground">
                      No repos match “{text}”
                    </p>
                  )}
                </div>
                {matchingRows.length > 0 && (
                  <DropdownMenuGroup
                    ref={rowsRef}
                    role="menu"
                    aria-label="Repositories"
                    className="min-h-0 overflow-y-auto"
                  >
                    {/* Each source row consumes the menu handlers here, avoiding a relay-only component. */}
                    {matchingRows.map((row) => (
                      <DropdownMenuCheckboxItem
                        key={row.source}
                        checked={row.checked}
                        onCheckedChange={() => onToggleSource(row.source)}
                        onSelect={onKeepDropdownOpen}
                        aria-label={`${row.source}, ${row.count} ${pluralize(row.count, 'skill')}`}
                        title={
                          row.source === LOCAL_SOURCE_LABEL
                            ? 'Skills with no recorded repository'
                            : undefined
                        }
                        className="gap-2"
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {row.source}
                        </span>
                        <span className="ml-auto text-xs text-muted-foreground in-data-highlighted:text-accent-foreground">
                          {row.count}
                        </span>
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuGroup>
                )}
              </>
            ))
            .exhaustive()
        }
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
