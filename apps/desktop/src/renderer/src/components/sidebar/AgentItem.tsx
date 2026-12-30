import {
  EyeOff,
  FolderOpen,
  Link2,
  MoreHorizontal,
  Terminal,
  Trash2,
} from 'lucide-react'
import type React from 'react'
import { useRef, useState } from 'react'
import { match, P } from 'ts-pattern'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/src/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'
import { useOpenFolder } from '@/renderer/src/hooks/useOpenFolder'
import { useUpdateSettings } from '@/renderer/src/hooks/useUpdateSettings'
import { cn, toggleArrayMember } from '@/renderer/src/lib/utils'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import { setAgentToDelete } from '@/renderer/src/redux/slices/agentsSlice'
import { selectHiddenAgentIds } from '@/renderer/src/redux/slices/settingsSlice'
import {
  selectAgent,
  setCleanupAgentTarget,
} from '@/renderer/src/redux/slices/uiSlice'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type { AbsolutePath, Agent, SkillCount } from '@/shared/types'

interface AgentItemProps {
  agent: Agent
  focusFallbackRef?: React.RefObject<HTMLElement | null>
}

/**
 * Build skill count display text
 * @param linked - Number of symlinked skills
 * @param local - Number of local skills
 * @returns
 * - "3 linked, 1 local" (both present)
 * - "3 linked" (only linked)
 * - "1 local" (only local)
 * - null (neither)
 * @example
 * buildSkillCountText(3, 1) // => "3 linked, 1 local"
 * buildSkillCountText(0, 2) // => "2 local"
 */
function buildSkillCountText(
  linked: SkillCount,
  local: SkillCount,
): string | null {
  const parts: string[] = []
  if (linked > 0) parts.push(`${linked} linked`)
  if (local > 0) parts.push(`${local} local`)
  return parts.length > 0 ? parts.join(', ') : null
}

/**
 * Show the scanned path on hover, abbreviating the home shared by both paths.
 * @example getAgentTooltipPath(agent.path, sourceStats?.path)
 */
function getAgentTooltipPath(
  path: AbsolutePath,
  sourcePath?: AbsolutePath,
): string {
  const sourceSuffix = '/.agents/skills'
  const home =
    sourcePath?.endsWith(sourceSuffix) &&
    sourcePath.slice(0, -sourceSuffix.length)
  if (home && path.startsWith(`${home}/`)) return `~${path.slice(home.length)}/`
  return `${path}/`
}

/**
 * Single agent item in the sidebar
 * The filter and its actions menu are separate keyboard stops.
 * Shows "N linked, M local" skill counts.
 * Hover tooltip displays the agent's skills folder path, plus any older folder
 * of the agent that still holds skills this row does not count.
 */
export const AgentItem = function AgentItem({
  agent,
  focusFallbackRef,
}: AgentItemProps): React.ReactElement {
  const dispatch = useAppDispatch()
  const { selectedAgentId, sourceStats } = useAppSelector((state) => state.ui)
  const hiddenAgentIds = useAppSelector(selectHiddenAgentIds)
  const isSelected = selectedAgentId === agent.id
  const isHidden = hiddenAgentIds.includes(agent.id)
  const [contextOpen, setContextOpen] = useState(false)
  const actionsRef = useRef<HTMLButtonElement>(null)
  const focusFirstActionOnEntry = useRef(false)
  const returnFocusTarget = useRef<HTMLElement | null>(null)
  const { revealInFinder, openInTerminal } = useOpenFolder()
  const updateSettings = useUpdateSettings()

  const handleClick = (): void => {
    // agent.exists is boolean.
    return match(agent.exists)
      .with(false, () => undefined)
      .with(true, () => {
        dispatch(
          selectAgent(
            // isSelected is boolean.
            match(isSelected)
              .with(true, () => null)
              .with(false, () => agent.id)
              .exhaustive(),
          ),
        )
      })
      .exhaustive()
  }

  const handleContextMenu = (
    event: React.SyntheticEvent<HTMLButtonElement>,
  ): void => {
    event.preventDefault()
    // agent.exists is boolean.
    return match(agent.exists)
      .with(false, () => undefined)
      .with(true, () => {
        // Row shortcuts bypass the dropdown trigger, so restore their invoker on close.
        returnFocusTarget.current = event.currentTarget
        setContextOpen(true)
      })
      .exhaustive()
  }

  const handleContextKey = (
    event: React.KeyboardEvent<HTMLButtonElement>,
  ): void => {
    if (
      event.key === 'ContextMenu' ||
      (event.shiftKey && event.key === 'F10')
    ) {
      handleContextMenu(event)
    }
  }

  const handleMenuOpenChange = (
    open: boolean,
    activation?: 'click-only',
  ): void => {
    focusFirstActionOnEntry.current = open && activation === 'click-only'
    // The named Actions button opens on click or keyboard input and lets Radix restore its focus.
    // open is boolean.
    match(open)
      .with(true, () => {
        returnFocusTarget.current = null
      })
      .with(false, () => undefined)
      .exhaustive()
    setContextOpen(open)
  }

  const handleRevealInFinder = (): void => {
    void revealInFinder(agent.path)
  }

  const handleOpenInTerminal = (): void => {
    void openInTerminal(agent.path)
  }

  const handleDelete = (): void => {
    dispatch(setAgentToDelete(agent))
  }

  const handleCleanupMissing = (): void => {
    // Opens `CleanupAgentDialog`. The dialog itself dispatches the scoped
    // `fetchSyncPreview({ agentId })` once it mounts, so we don't need
    // to chain it here — keeps the menu handler synchronous.
    dispatch(setCleanupAgentTarget(agent.id))
  }

  const handleToggleHidden = (): void => {
    updateSettings({
      hiddenAgentIds: toggleArrayMember(hiddenAgentIds, agent.id),
    })
    setContextOpen(false)
  }

  // agent.exists is boolean.
  const skillCountText = match(agent.exists)
    .with(true, () =>
      buildSkillCountText(agent.skillCount, agent.localSkillCount),
    )
    .with(false, () => null)
    .exhaustive()

  const tooltipPath = getAgentTooltipPath(agent.path, sourceStats?.path)

  return (
    <div className="group/agent relative">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            // skillCountText is string | null.
            aria-label={`Filter skills by ${agent.name}${match(skillCountText)
              .with(null, '', () => '')
              .with(P.string, (skillCountText) => ` (${skillCountText})`)
              .exhaustive()}`}
            aria-pressed={isSelected}
            aria-disabled={!agent.exists}
            className={cn(
              'flex w-full items-center gap-2 min-h-8 py-1 px-2 rounded-md transition-colors border-l-4 border-l-transparent text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
              agent.exists &&
                'cursor-pointer pr-8 group-hover/agent:bg-muted/50',
              isSelected && 'border-l-primary bg-primary/10',
            )}
            onClick={handleClick}
            onKeyDown={handleContextKey}
            onContextMenu={handleContextMenu}
          >
            <span
              className={cn(
                'text-sm truncate min-w-0',
                !agent.exists && 'text-muted-foreground',
              )}
            >
              {agent.name}
            </span>
            {/* The counts give way before the name does; the tooltip keeps them. */}
            {skillCountText && (
              <span
                className={cn(
                  'min-w-0 shrink-[999] truncate text-dense',
                  // Muted text is 4.44:1 on the selected tint of the tinted dark themes.
                  // isSelected is boolean.
                  match(isSelected)
                    .with(true, () => 'text-foreground')
                    .with(false, () => 'text-muted-foreground')
                    .exhaustive(),
                )}
              >
                {skillCountText}
              </span>
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">
          <span>{tooltipPath}</span>
          {
            // skillCountText is string | null.
            match(skillCountText)
              .with(null, '', () => null)
              .with(P.string, (skillCountText) => (
                <span className="block">{skillCountText}</span>
              ))
              .exhaustive()
          }
          {agent.formerFolders?.map((folder) => (
            <span key={folder.path} className="block">
              {folder.skillCount} {pluralize(folder.skillCount, 'skill')} left
              in older folder{' '}
              {getAgentTooltipPath(folder.path, sourceStats?.path)}
            </span>
          ))}
        </TooltipContent>
      </Tooltip>
      {
        // agent.exists is boolean.
        match(agent.exists)
          .with(true, () => (
            <DropdownMenu
              open={contextOpen}
              onOpenChange={handleMenuOpenChange}
            >
              <DropdownMenuTrigger
                ref={actionsRef}
                aria-label={`Actions for ${agent.name}`}
                className="absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:text-foreground"
                onClick={(event) => {
                  // Radix handles pointerdown and keydown; assistive activation can send only a click.
                  if (event.detail === 0)
                    handleMenuOpenChange(!contextOpen, 'click-only')
                }}
                onKeyDown={handleContextKey}
                onContextMenu={handleContextMenu}
              >
                <MoreHorizontal aria-hidden="true" className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onFocus={(event) => {
                  // A click-only activation does not update Radix's last-input modality.
                  if (
                    !focusFirstActionOnEntry.current ||
                    event.target !== event.currentTarget
                  )
                    return
                  focusFirstActionOnEntry.current = false
                  const firstAction =
                    event.currentTarget.querySelector<HTMLElement>(
                      '[role="menuitem"]:not([aria-disabled="true"])',
                    )
                  // firstAction is HTMLElement | null.
                  match(firstAction)
                    .with(P.nonNullable, (firstAction) => {
                      event.preventDefault()
                      firstAction.focus({ preventScroll: true })
                    })
                    .with(null, () => undefined)
                    .exhaustive()
                }}
                onCloseAutoFocus={(event) => {
                  const shortcutTarget = returnFocusTarget.current
                  returnFocusTarget.current = null
                  // Radix restores a mounted Actions trigger according to how the menu closed.
                  // shortcutTarget is HTMLElement | null, actionsRef.current?.isConnected is boolean | undefined.
                  return match([
                    shortcutTarget,
                    actionsRef.current?.isConnected,
                  ])
                    .with([null, true], () => undefined)
                    .with(
                      [P.nonNullable, P._],
                      [null, P.union(undefined, false)],
                      () => {
                        // Settings or a rescan can remove the invoker while its menu is open.
                        // shortcutTarget?.isConnected is boolean | undefined.
                        const target = match(shortcutTarget?.isConnected)
                          .with(true, () => shortcutTarget)
                          .with(
                            undefined,
                            false,
                            () => focusFallbackRef?.current,
                          )
                          .exhaustive()
                        // target is HTMLElement | null | undefined.
                        match(target)
                          .with(P.nonNullable, (target) => {
                            event.preventDefault()
                            // A dialog or outside control may already have claimed focus.
                            if (document.activeElement === document.body)
                              target.focus()
                          })
                          .with(P.nullish, () => undefined)
                          .exhaustive()
                      },
                    )
                    .exhaustive()
                }}
              >
                {/* Folder actions go above destructive items so accidental keyboard */}
                {/* navigation (Down arrow → Enter) lands on a safe action first. */}
                {/* `onSelect` (not `onClick`) — Radix DropdownMenu.Item only fires */}
                {/* `onSelect` for keyboard activation (Enter/Space). It also runs while */}
                {/* the item has the focus, which a dialog needs to return it later. */}
                <DropdownMenuItem onSelect={handleRevealInFinder}>
                  <FolderOpen className="h-4 w-4 mr-2" />
                  Reveal in Finder
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={handleOpenInTerminal}>
                  <Terminal className="h-4 w-4 mr-2" />
                  Open in Terminal
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={handleToggleHidden}>
                  <EyeOff className="h-4 w-4 mr-2" />
                  {
                    // isHidden is boolean.
                    match(isHidden)
                      .with(true, () => 'Show in sidebar')
                      .with(false, () => 'Hide from sidebar')
                      .exhaustive()
                  }
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={handleCleanupMissing}>
                  <Link2 className="h-4 w-4 mr-2" />
                  Cleanup missing skills…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={handleDelete}
                  className="text-destructive focus:bg-destructive focus:text-destructive-foreground"
                >
                  <Trash2 className="h-4 w-4 mr-2" />
                  Delete skills folder…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ))
          .with(false, () => null)
          .exhaustive()
      }
    </div>
  )
}
