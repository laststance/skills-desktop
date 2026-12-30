import { Link2, Loader2 } from 'lucide-react'
import type React from 'react'
import { toast } from 'sonner'
import { match } from 'ts-pattern'

import { DialogIconHeader } from '@/renderer/src/components/shared/dialog-icon-header'
import { StatRow } from '@/renderer/src/components/shared/stat-row'
import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
} from '@/renderer/src/components/ui/dialog'
import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { useDialogFocusReturn } from '@/renderer/src/hooks/useDialogFocusReturn'
import { useExecuteSync } from '@/renderer/src/hooks/useExecuteSync'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  clearCleanupAgentTarget,
  fetchSyncPreview,
  selectCleanupAgentTarget,
  selectSyncPreview,
} from '@/renderer/src/redux/slices/uiSlice'
import { errorToastDescription } from '@/renderer/src/utils/errorToastDescription'
import { pluralize } from '@/renderer/src/utils/pluralize'
import { AGENT_DEFINITIONS } from '@/shared/constants'
import type { AgentName } from '@/shared/types'

/**
 * Per-agent cleanup dialog.
 * Opens when the user picks "Cleanup missing skills..." from `AgentItem`'s
 * right-click menu. Triggers a scoped `fetchSyncPreview({ agentId })`,
 * shows the resulting `toCreate` count, and on confirm dispatches
 * `executeSyncAction({ agentId })` to recreate just
 * that agent's missing symlinks.
 *
 * Lifecycle:
 * 1. `setCleanupAgentTarget(agentId)` from AgentItem
 * 2. This component mounts, dispatches `fetchSyncPreview({ agentId })`
 * 3. Render the count + Create button once preview lands
 * 4. On confirm: `executeSyncAction({ agentId })` → `SyncResultDialog`
 *    takes over to display the per-item diff
 * 5. The fulfilled reducer closes the preview and publishes results atomically.
 *    Cancellation or preview failure dispatches {@link clearCleanupAgentTarget}.
 */
export const CleanupAgentDialog =
  function CleanupAgentDialog(): React.ReactElement | null {
    const dispatch = useAppDispatch()
    const focusReturn = useDialogFocusReturn()
    const cleanupAgentTarget = useAppSelector(selectCleanupAgentTarget)
    const syncPreview = useAppSelector(selectSyncPreview)
    const isSyncing = useAppSelector((state) => state.ui.isSyncing)

    const { run: executeCleanup, isExecuting } =
      useExecuteSync('Cleanup failed')

    // Trigger the scoped preview as soon as the dialog opens. We re-fetch
    // every time `cleanupAgentTarget` changes so closing-then-reopening on
    // a different agent doesn't render stale numbers. If the preview thunk
    // rejects (IPC failure, missing source dir, etc.) we close the dialog
    // and surface a toast — otherwise it would hang on the loading spinner
    // forever with no way to recover.
    useCycleEffect(() => {
      if (!cleanupAgentTarget) return

      // Ignore obsolete responses after closing or switching the agent.
      let isCurrent = true
      dispatch(fetchSyncPreview({ agentId: cleanupAgentTarget })).then(
        (action) => {
          // isCurrent is boolean.
          return match(isCurrent)
            .with(false, () => undefined)
            .with(true, () => {
              if (fetchSyncPreview.rejected.match(action)) {
                toast.error('Failed to load cleanup preview', {
                  description: errorToastDescription(action),
                })
                dispatch(clearCleanupAgentTarget())
              }
            })
            .exhaustive()
        },
      )
      return (): void => {
        isCurrent = false
      }
    }, [cleanupAgentTarget, dispatch])

    const handleClose = (): void => {
      // isExecuting is boolean.
      match(isExecuting)
        .with(false, () => {
          dispatch(clearCleanupAgentTarget())
        })
        .with(true, () => undefined)
        .exhaustive()
    }

    const handleCleanup = async (): Promise<void> => {
      // When the dialog is closed this handler can still exist from the
      // stable hook order; only execute once a concrete agent owns the flow.
      if (!cleanupAgentTarget) return

      // The fulfilled reducer closes this preview atomically with publishing results.
      await executeCleanup({ agentId: cleanupAgentTarget })
    }

    if (!cleanupAgentTarget) return null

    // Stale-preview guard: only trust the preview when its `forAgent`
    // matches the currently-targeted agent. Defends against the race
    // where a previous agent's preview lands while a new fetch is in flight.
    const previewMatchesTarget =
      syncPreview?.forAgent === cleanupAgentTarget ? syncPreview : null

    const agentName: AgentName | undefined = AGENT_DEFINITIONS.find(
      (a) => a.id === cleanupAgentTarget,
    )?.name

    const conflictCount = previewMatchesTarget?.conflicts.length ?? 0
    const missingCount = previewMatchesTarget?.toCreate ?? 0
    const alreadySyncedCount = previewMatchesTarget?.alreadySynced ?? 0
    const hasWork = missingCount > 0
    const isLoadingPreview = !previewMatchesTarget

    return (
      <Dialog open onOpenChange={handleClose}>
        <DialogContent className="max-w-md" {...focusReturn}>
          <DialogHeader>
            <DialogIconHeader
              icon={Link2}
              title={`Cleanup missing skills${agentName ? ` — ${agentName}` : ''}`}
            />

            <DialogDescription>
              Creates a symlink in {agentName ?? 'this agent'} for every skill
              in ~/.agents/skills that it is missing. Nothing is deleted.
            </DialogDescription>
          </DialogHeader>

          {isLoadingPreview ? (
            <div className="py-6 flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Checking symlinks…
            </div>
          ) : (
            <div className="py-4 space-y-2 text-sm">
              <StatRow
                label="Skills in ~/.agents/skills"
                value={previewMatchesTarget.totalSkills}
              />

              <StatRow
                label="Symlinks to create"
                value={missingCount}
                // hasWork is boolean.
                tone={match(hasWork)
                  .with(true, () => 'primary' as const)
                  .with(false, () => 'default' as const)
                  .exhaustive()}
              />

              {alreadySyncedCount > 0 && (
                <StatRow label="Already linked" value={alreadySyncedCount} />
              )}
              {conflictCount > 0 && (
                <StatRow
                  label="Conflicts (skipped)"
                  value={conflictCount}
                  tone="warning"
                />
              )}
              {!hasWork && conflictCount === 0 && (
                <p className="text-muted-foreground pt-1">
                  {previewMatchesTarget.totalAgents === 0
                    ? 'This agent is no longer available. Close and refresh the agent list.'
                    : 'Every skill is already linked.'}
                </p>
              )}
              {conflictCount > 0 && (
                <p className="text-xs text-muted-foreground pt-1">
                  A conflict is a real folder where the symlink would go. It
                  stays as it is; check this agent's folder yourself.
                </p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={handleClose}
              disabled={isExecuting}
            >
              {
                // hasWork is boolean.
                match(hasWork)
                  .with(true, () => 'Cancel')
                  .with(false, () => 'Close')
                  .exhaustive()
              }
            </Button>
            {hasWork && (
              <Button
                onClick={handleCleanup}
                disabled={isExecuting || isSyncing}
              >
                {
                  // isExecuting is boolean.
                  match(isExecuting)
                    .with(true, () => (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        Creating symlinks…
                      </>
                    ))
                    .with(
                      false,
                      () =>
                        `Create ${missingCount} ${pluralize(missingCount, 'symlink')}`,
                    )
                    .exhaustive()
                }
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }
