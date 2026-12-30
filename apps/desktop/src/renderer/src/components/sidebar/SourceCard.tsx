import {
  FileText,
  Folder,
  FolderOpen,
  MoreVertical,
  RefreshCw,
  Terminal,
} from 'lucide-react'
import type React from 'react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import { Card, CardContent } from '@/renderer/src/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/src/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'
import { useInitialEffect } from '@/renderer/src/hooks/useInitialEffect'
import { useOpenFolder } from '@/renderer/src/hooks/useOpenFolder'
import { cn } from '@/renderer/src/lib/utils'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import { fetchAgents } from '@/renderer/src/redux/slices/agentsSlice'
import { checkProtection } from '@/renderer/src/redux/slices/protectionSlice'
import { fetchStaleLockEntries } from '@/renderer/src/redux/slices/skillLockSlice'
import { fetchSkills } from '@/renderer/src/redux/slices/skillsSlice'
import {
  clearExcludedSkillTypeFilters,
  clearSelectedSources,
  fetchSourceStats,
  selectAgent,
  setSearchQuery,
  setSkillTypeFilter,
} from '@/renderer/src/redux/slices/uiSlice'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type { AbsolutePath } from '@/shared/types'
import { toSearchQuery } from '@/shared/types'

import { SkillLockDialog } from './SkillLockDialog'

/**
 * Source directory card showing stats, the skill lock, refresh, and folder actions
 * Clicking the path clears all filters to show all skills
 */
export const SourceCard = function SourceCard(): React.ReactElement {
  const dispatch = useAppDispatch()
  const { sourceStats, isRefreshing, selectedAgentId } = useAppSelector(
    (state) => state.ui,
  )
  const isActive = selectedAgentId === null
  const [contextOpen, setContextOpen] = useState(false)
  const { revealInFinder, openInTerminal } = useOpenFolder()
  // The path stays while the dialog fades out, also when the file is gone by then.
  const [skillLock, setSkillLock] = useState<{
    path: AbsolutePath
    isOpen: boolean
  } | null>(null)
  const skillLockButtonRef = useRef<HTMLButtonElement>(null)
  const refreshButtonRef = useRef<HTMLButtonElement>(null)

  useInitialEffect(() => {
    dispatch(fetchSourceStats())
  })

  const handleRefresh = async (): Promise<void> => {
    // Not awaited: as in `refreshAllData`, a failed lock scan only hides the
    // stale count, and a failed protection check keeps the last state. The skill
    // data did refresh, so no failure toast.
    void dispatch(fetchStaleLockEntries())
    void dispatch(checkProtection())
    try {
      await Promise.all([
        dispatch(fetchSourceStats()).unwrap(),
        dispatch(fetchSkills()).unwrap(),
        dispatch(fetchAgents()).unwrap(),
      ])
    } catch {
      toast.error('Failed to refresh data')
    }
  }

  /**
   * Click path text → clear all filters and show all skills
   */
  const handlePathClick = (): void => {
    dispatch(selectAgent(null))
    dispatch(setSearchQuery(toSearchQuery('')))
    // Drop the source-repo include filter too — the card's contract ("clear
    // all filters and show all skills") was previously half-kept, leaving a
    // repo narrow active after the click.
    dispatch(clearSelectedSources())
    // selectAgent no longer resets the skill-type axes (filters persist across
    // agent switches), so the clear-all contract resets them explicitly —
    // otherwise a persisted 'orphan'/'local' survives this click.
    dispatch(setSkillTypeFilter('all'))
    dispatch(clearExcludedSkillTypeFilters())
  }

  /**
   * Right-click on the card body opens the same DropdownMenu the kebab opens.
   * `preventDefault` suppresses the OS context menu; `stopPropagation` keeps
   * the Card-level `onClick` (which clears filters) from also firing.
   * No-ops while sourceStats hasn't loaded — without a path there is nothing
   * to reveal.
   */
  const handleContextMenu = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    // sourceStats is SourceStats | null.
    return match(sourceStats)
      .with(null, () => undefined)
      .with(P.nonNullable, () => {
        setContextOpen(true)
      })
      .exhaustive()
  }

  const handleRevealInFinder = (): void => {
    // sourceStats is SourceStats | null.
    return match(sourceStats)
      .with(null, () => undefined)
      .with(P.nonNullable, (sourceStats) => {
        void revealInFinder(sourceStats.path)
      })
      .exhaustive()
  }

  const handleOpenInTerminal = (): void => {
    // sourceStats is SourceStats | null.
    return match(sourceStats)
      .with(null, () => undefined)
      .with(P.nonNullable, (sourceStats) => {
        void openInTerminal(sourceStats.path)
      })
      .exhaustive()
  }

  const handleContextOpenChange = (open: boolean): void => {
    if (!open) setContextOpen(false)
  }

  const handleRefreshClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    handleRefresh()
  }

  const handleSkillLockClick = (
    e: React.MouseEvent,
    path: AbsolutePath,
  ): void => {
    e.stopPropagation()
    setSkillLock({ path, isOpen: true })
  }

  const handleSkillLockCloseAutoFocus = (event: Event): void => {
    event.preventDefault()
    // A refresh behind the dialog removes the button when the file is gone.
    const target = skillLockButtonRef.current ?? refreshButtonRef.current
    target?.focus()
  }

  const handleKebabClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    setContextOpen((prev) => !prev)
  }

  const skillLockPath = sourceStats?.skillLockPath

  return (
    <>
      <DropdownMenu open={contextOpen} onOpenChange={handleContextOpenChange}>
        <Card
          className={cn(
            'bg-card/50 transition-colors cursor-pointer',
            isActive && 'border-l-4 border-l-primary bg-primary/5',
          )}
          onClick={handlePathClick}
          onContextMenu={handleContextMenu}
          title="Click to clear filters and show all skills"
        >
          {/* The 3px that the selected edge takes, so the content never moves. */}
          <CardContent className={cn('p-3', !isActive && 'pl-[15px]')}>
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <Folder className="h-4 w-4 text-primary" />
              </div>
              <div className="flex items-center gap-1">
                {skillLockPath && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        ref={skillLockButtonRef}
                        variant="ghost"
                        size="icon"
                        aria-label="View .skill-lock.json"
                        // Empty, or the title of the card shows on top of the tooltip.
                        title=""
                        onClick={(e) => handleSkillLockClick(e, skillLockPath)}
                      >
                        <FileText className="h-3 w-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      View .skill-lock.json
                    </TooltipContent>
                  </Tooltip>
                )}
                <Button
                  ref={refreshButtonRef}
                  variant="ghost"
                  size="icon"
                  // isRefreshing is boolean.
                  aria-label={match(isRefreshing)
                    .with(true, () => 'Refreshing skills and agent status')
                    .with(false, () => 'Refresh skills and agent status')
                    .exhaustive()}
                  onClick={handleRefreshClick}
                  disabled={isRefreshing}
                >
                  <RefreshCw
                    // isRefreshing is boolean.
                    className={`h-3 w-3 ${match(isRefreshing)
                      .with(true, () => 'animate-spin')
                      .with(false, () => '')
                      .exhaustive()}`}
                  />
                </Button>
                {/* Kebab uses asChild so the Button itself becomes the trigger — */}
                {/* avoids a nested button (a11y violation) and routes the open */}
                {/* state through the controlled `contextOpen` flag. */}
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Source folder actions"
                    disabled={!sourceStats}
                    onClick={handleKebabClick}
                  >
                    <MoreVertical className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
              </div>
            </div>
            <div className="hover:text-primary transition-colors">
              <p className="text-sm font-medium truncate">~/.agents/skills</p>
              {
                // sourceStats is SourceStats | null.
                // sourceStats.isUnreadable is boolean | undefined.
                match(sourceStats)
                  .with(P.nonNullable, (sourceStats) =>
                    match(sourceStats.isUnreadable)
                      .with(true, () => (
                        // A folder we could not open must never be reported as "0 skills" —
                        // that reads as "you have no skills" and sends users reinstalling.
                        // `needs-review` is DESIGN.md's token for a state like this;
                        // the `text-amber-300` exception is only for badge text sitting
                        // on an amber tint, and this notice has no background.
                        <div className="mt-2 text-xs text-needs-review">
                          Folder could not be read — check its permissions
                        </div>
                      ))
                      .with(undefined, false, () => (
                        <div className="flex gap-4 mt-2 text-xs text-muted-foreground">
                          <span>
                            {sourceStats.skillCount}{' '}
                            {pluralize(sourceStats.skillCount, 'skill')}
                          </span>
                          <span>{sourceStats.totalSize}</span>
                        </div>
                      ))
                      .exhaustive(),
                  )
                  .with(null, () => null)
                  .exhaustive()
              }
            </div>
          </CardContent>
        </Card>
        <DropdownMenuContent align="end">
          {/* `onSelect` (not `onClick`) — Radix DropdownMenu.Item only fires */}
          {/* `onSelect` for keyboard activation (Enter/Space). `onClick` would */}
          {/* silently no-op for keyboard-only users. */}
          <DropdownMenuItem onSelect={handleRevealInFinder}>
            <FolderOpen className="h-4 w-4 mr-2" />
            Reveal in Finder
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handleOpenInTerminal}>
            <Terminal className="h-4 w-4 mr-2" />
            Open in Terminal
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Outside the card: React events of a dialog bubble to its React parents, so
        a click in it would clear the filters. */}
      {
        // skillLock is { path: AbsolutePath; isOpen: boolean; } | null.
        match(skillLock)
          .with(P.nonNullable, (skillLock) => (
            <SkillLockDialog
              path={skillLock.path}
              open={skillLock.isOpen}
              onOpenChange={(isOpen) => setSkillLock({ ...skillLock, isOpen })}
              onCloseAutoFocus={handleSkillLockCloseAutoFocus}
            />
          ))
          .with(null, () => null)
          .exhaustive()
      }
    </>
  )
}
