import { MoreVertical, Trash2 } from 'lucide-react'
import type React from 'react'
import { useRef } from 'react'
import { match, P } from 'ts-pattern'

import { DestructiveConfirmDialog } from '@/renderer/src/components/shared/DestructiveConfirmDialog'
import { PathText } from '@/renderer/src/components/shared/PathText'
import { Button } from '@/renderer/src/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/src/components/ui/dropdown-menu'
import { useDeleteAgentFolders } from '@/renderer/src/hooks/useDeleteAgentFolders'
import type { AgentFolderGroup } from '@/renderer/src/redux/slices/uiSlice'
import { getAgentFolderDeleteDescription } from '@/renderer/src/utils/getAgentFolderDeleteDescription'
import { getAgentFolderDeleteNotices } from '@/renderer/src/utils/getAgentFolderDeleteNotices'
import type { Agent } from '@/shared/types'

/**
 * Adds a sidebar group's overflow menu and reviewed bulk folder-deletion dialog for AgentsSection.
 * @param props - Group, scanned agents, and stable focus target after cleanup.
 * @returns The menu trigger and confirmation dialog, kept mounted across rescans.
 * @example <AgentFoldersMenu agents={hiddenInstalled} />
 */
export function AgentFoldersMenu({
  agents,
  group = 'hidden',
  focusFallbackRef,
}: {
  agents: Agent[]
  group?: AgentFolderGroup
  focusFallbackRef?: React.RefObject<HTMLElement | null>
}): React.ReactElement {
  const deletion = useDeleteAgentFolders(agents, group)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const confirmedRef = useRef(false)
  const isUnused = group === 'unused'
  const folderCount = deletion.review?.agents.length ?? 0
  const notices = getAgentFolderDeleteNotices(
    deletion.review?.skippedCount ?? 0,
    deletion.protectedCount,
    group,
  )

  return (
    <>
      {
        // agents is Agent[].
        match(agents)
          .with([P._, ...P.array()], () => (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={triggerRef}
                  variant="ghost"
                  size="icon"
                  className="absolute right-0 top-0 size-6 text-muted-foreground"
                  // isUnused is boolean.
                  aria-label={match(isUnused)
                    .with(true, () => 'Not installed agent actions')
                    .with(false, () => 'Hidden agent actions')
                    .exhaustive()}
                  disabled={deletion.isDeleting}
                >
                  <MoreVertical aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onCloseAutoFocus={(event) => {
                  // Let the confirmation receive focus instead of the closing menu trigger.
                  // deletion.review can be null.
                  match(deletion.review)
                    .with(P.nonNullable, () => {
                      event.preventDefault()
                    })
                    .with(null, () => undefined)
                    .exhaustive()
                }}
              >
                <DropdownMenuItem
                  onSelect={() => {
                    confirmedRef.current = false
                    deletion.openReview()
                  }}
                  disabled={!deletion.canDelete}
                  className="text-destructive focus:bg-destructive focus:text-destructive-foreground"
                  // deletion.canDelete is boolean.
                  // isUnused is boolean.
                  title={match(deletion.canDelete)
                    .with(true, () => undefined)
                    .with(false, () =>
                      match(isUnused)
                        .with(
                          true,
                          () => 'No empty agent folders can be deleted',
                        )
                        .with(
                          false,
                          () => 'No separate skills folders can be deleted',
                        )
                        .exhaustive(),
                    )
                    .exhaustive()}
                >
                  <Trash2 aria-hidden="true" />
                  {
                    // isUnused is boolean.
                    match(isUnused)
                      .with(true, () => 'Delete empty agent folders…')
                      .with(false, () => 'Delete skills folders…')
                      .exhaustive()
                  }
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ))
          .with([], () => null)
          .exhaustive()
      }
      <DestructiveConfirmDialog
        open={Boolean(deletion.review)}
        onClose={deletion.closeReview}
        onConfirm={() => {
          confirmedRef.current = true
          deletion.deleteAction()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // Cleanup can remove the trigger during the rescan; the heading persists.
          // confirmedRef.current is boolean.
          const focusTarget = match(confirmedRef.current)
            .with(true, () => focusFallbackRef?.current ?? triggerRef.current)
            .with(false, () => triggerRef.current ?? focusFallbackRef?.current)
            .exhaustive()
          focusTarget?.focus()
        }}
        loading={deletion.isDeleting}
        // isUnused is boolean.
        title={match(isUnused)
          .with(true, () => 'Delete empty agent folders?')
          .with(false, () => 'Delete hidden agents’ skills folders?')
          .exhaustive()}
        description={
          <div className="space-y-3">
            {notices.map((notice) => (
              <p key={notice}>{notice}</p>
            ))}
            <p>{getAgentFolderDeleteDescription(group, folderCount)}</p>
            <ul
              // isUnused is boolean.
              aria-label={match(isUnused)
                .with(true, () => 'Empty agent folders to delete')
                .with(false, () => 'Skills folders to delete')
                .exhaustive()}
              className="max-h-48 overflow-y-auto space-y-2 rounded-md border p-3"
            >
              {deletion.review?.agents.map((agent) => (
                <li key={agent.id}>
                  <span className="block text-foreground">{agent.name}</span>
                  <PathText
                    // isUnused is boolean.
                    path={
                      match(isUnused)
                        .with(true, () => agent.emptyParentFolder?.path)
                        .with(false, () => agent.path)
                        .exhaustive() ?? ''
                    }
                  />
                </li>
              ))}
            </ul>
            <p>
              {
                // isUnused is boolean.
                match(isUnused)
                  .with(
                    true,
                    () =>
                      'Only empty, separate parent folders are removed. You can restore deleted folders from Trash.',
                  )
                  .with(
                    false,
                    () =>
                      'Shared source skills and visible agents are kept. You can restore deleted folders from Trash.',
                  )
                  .exhaustive()
              }
            </p>
          </div>
        }
        confirmLabel="Delete folders"
        loadingLabel="Deleting folders…"
      />
    </>
  )
}
