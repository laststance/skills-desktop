import { ChevronDown, GitBranch } from 'lucide-react'
import type React from 'react'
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
 * Hosts the repository filter menu used by the Installed toolbar. The menu
 * never grows past the window: only the source rows scroll, so the mode and
 * the two actions stay in reach however many repositories there are.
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
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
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
        align="end"
        collisionPadding={8}
        className="flex max-h-(--radix-dropdown-menu-content-available-height) w-72 flex-col"
      >
        <DropdownMenuLabel>Source repository</DropdownMenuLabel>
        {
          // sourceFilter.dropdownRows is SourceFilterRow[].
          match(sourceFilter.dropdownRows)
            .with([], () => (
              <DropdownMenuItem disabled>
                No source repositories
              </DropdownMenuItem>
            ))
            .with([P._, ...P.array()], () => (
              <>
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
                <DropdownMenuSeparator className="shrink-0" />
                <DropdownMenuGroup className="min-h-0 overflow-y-auto">
                  {/* Each source row consumes the menu handlers here, avoiding a relay-only component. */}
                  {sourceFilter.dropdownRows.map((row) => (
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
              </>
            ))
            .exhaustive()
        }
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
