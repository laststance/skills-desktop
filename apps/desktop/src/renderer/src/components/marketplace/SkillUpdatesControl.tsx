import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  RefreshCw,
} from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Badge } from '@/renderer/src/components/ui/badge'
import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { ScrollArea } from '@/renderer/src/components/ui/scroll-area'
import { useAppDispatch } from '@/renderer/src/redux/hooks'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import type {
  SkillUpdateItemResult,
  SkillUpdateItemStatus,
  SkillUpdateOutcome,
  SkillUpdateProgress,
} from '@/shared/types'

type UpdateRunState = 'idle' | 'checking' | 'updating'

interface SkillUpdatesState {
  open: boolean
  runState: UpdateRunState
  outcome: SkillUpdateOutcome | null
  progress: SkillUpdateProgress | null
  error: string | null
}

const initialSkillUpdatesState: SkillUpdatesState = {
  open: false,
  runState: 'idle',
  outcome: null,
  progress: null,
  error: null,
}

const STATUS_PRESENTATION: Record<
  SkillUpdateItemStatus,
  {
    label: string
    variant: 'valid' | 'missing' | 'broken' | 'destructive'
  }
> = {
  'update-available': { label: 'Update available', variant: 'valid' },
  updated: { label: 'Updated', variant: 'valid' },
  current: { label: 'Current', variant: 'missing' },
  skipped: { label: 'Skipped', variant: 'missing' },
  'missing-upstream': { label: 'Missing upstream', variant: 'broken' },
  failed: { label: 'Failed', variant: 'destructive' },
}

/**
 * Owns the self-contained update-check workflow for the Marketplace header.
 *
 * Unlike install state, update state has exactly one consumer — this button +
 * dialog pair — so keeping it local avoids widening the marketplace Redux
 * contract for an ephemeral modal session. The update backend remains the
 * source of truth; the hook only mirrors IPC progress and terminal outcomes.
 *
 * @returns State and actions consumed by {@link SkillUpdatesControl}.
 * @example
 * const updates = useSkillUpdates()
 * void updates.startCheck()
 */
function useSkillUpdates({ onClosed }: { onClosed: () => void }): {
  state: SkillUpdatesState
  startCheck: () => Promise<void>
  runUpdate: (skillNames: string[]) => Promise<void>
  cancelCheck: () => Promise<void>
  close: () => void
} {
  const dispatch = useAppDispatch()
  const [state, setState] = useState(initialSkillUpdatesState)
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])
  const runIdRef = useRef(0)
  const inFlightRef = useRef(false)
  const activeOperationIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!window.electron?.skillsCli?.onUpdateProgress) return undefined
    return window.electron.skillsCli.onUpdateProgress((progress) => {
      // Two update invocations may overlap across windows or future callers;
      // only the invocation this dialog started is allowed to repaint it.
      if (progress.operationId !== activeOperationIdRef.current) return
      setState((current) => ({ ...current, progress }))
    })
  }, [])

  const patchState = useCallback((patch: Partial<SkillUpdatesState>): void => {
    setState((current) => ({ ...current, ...patch }))
  }, [])

  const startCheck = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    const runId = runIdRef.current + 1
    runIdRef.current = runId
    const operationId = crypto.randomUUID()
    activeOperationIdRef.current = operationId
    setState({
      open: true,
      runState: 'checking',
      outcome: null,
      progress: null,
      error: null,
    })
    try {
      const outcome = await window.electron.skillsCli.checkUpdates({
        operationId,
      })
      if (runIdRef.current !== runId) return
      setState((current) => ({
        ...current,
        outcome,
        error: outcome.success
          ? null
          : (outcome.userMessage ?? 'Update check failed'),
      }))
    } catch (error) {
      if (runIdRef.current !== runId) return
      patchState({
        error: error instanceof Error ? error.message : 'Update check failed',
      })
    } finally {
      if (runIdRef.current === runId) {
        if (activeOperationIdRef.current === operationId) {
          activeOperationIdRef.current = null
        }
        patchState({ runState: 'idle', progress: null })
        inFlightRef.current = false
      }
    }
  }, [patchState])

  const runUpdate = useCallback(
    async (skillNames: string[]): Promise<void> => {
      if (inFlightRef.current || skillNames.length === 0) return
      inFlightRef.current = true
      const runId = runIdRef.current + 1
      runIdRef.current = runId
      const operationId = crypto.randomUUID()
      activeOperationIdRef.current = operationId
      patchState({ runState: 'updating', progress: null, error: null })
      try {
        const outcome = await window.electron.skillsCli.applyUpdates({
          skills: skillNames,
          operationId,
        })
        if (runIdRef.current !== runId) return
        const mergedOutcome = mergeMutationOutcome(
          stateRef.current.outcome,
          outcome,
          skillNames,
        )
        const selectionComplete = outcome.results.length === skillNames.length
        const selectedClean =
          outcome.success &&
          selectionComplete &&
          outcome.results.every(
            (result) =>
              result.status === 'updated' || result.status === 'current',
          )
        const remainingAttention = mergedOutcome.results.some(
          (result) =>
            result.status !== 'updated' && result.status !== 'current',
        )
        if (selectedClean && !remainingAttention) {
          const updatedCount = outcome.results.filter(
            (result) => result.status === 'updated',
          ).length
          toast.success('Skill update complete', {
            description: `${updatedCount} ${updatedCount === 1 ? 'skill' : 'skills'} updated.`,
          })
          // A message on an updated row names old copies the update left alone.
          // Closing now would hide the only place that says where they are.
          const hasOldCopies = mergedOutcome.results.some(
            (result) => result.status === 'updated' && result.userMessage,
          )
          setState((current) => ({
            ...current,
            open: hasOldCopies,
            outcome: mergedOutcome,
            runState: 'idle',
            progress: null,
            error: null,
          }))
          if (!hasOldCopies) onClosed()
        } else {
          // The retry/move-copies nudge is only honest when rows the user
          // actually selected failed or were skipped: attention still owed by
          // rows outside the selection keeps the dialog open, but it is not a
          // failed update the user must act on.
          if (outcome.success && !selectedClean) {
            toast.info('Some skills were not updated', {
              description:
                'Review the per-skill status before retrying or moving local copies aside.',
            })
          }
          setState((current) => ({
            ...current,
            outcome: mergeMutationOutcome(current.outcome, outcome, skillNames),
            error:
              outcome.userMessage ??
              (selectionComplete
                ? null
                : 'Some selected skills are no longer installed. Run the check again before retrying.'),
          }))
        }
      } catch (error) {
        if (runIdRef.current !== runId) return
        patchState({
          error: error instanceof Error ? error.message : 'Skill update failed',
        })
      } finally {
        // A rejected or externally cancelled mutation can still have partially
        // applied earlier rows; every terminal attempt resynchronizes the slices.
        refreshAllData(dispatch)
        if (runIdRef.current === runId) {
          if (activeOperationIdRef.current === operationId) {
            activeOperationIdRef.current = null
          }
          patchState({ runState: 'idle', progress: null })
          inFlightRef.current = false
        }
      }
    },
    [dispatch, onClosed, patchState],
  )

  const cancelCheck = useCallback(async (): Promise<void> => {
    const operationId = activeOperationIdRef.current
    // Invalidate before the cancellation round-trip: a late outcome or progress
    // event from the old run must never repaint a newer check.
    activeOperationIdRef.current = null
    runIdRef.current += 1
    inFlightRef.current = false
    setState(initialSkillUpdatesState)
    onClosed()
    if (operationId) {
      // The cancellation round-trip is best-effort: the local run is already
      // invalidated and the dialog closed, so a rejected IPC must never surface
      // as an unhandled rejection — only as a record that backend cancellation
      // could not be confirmed.
      try {
        await window.electron.skillsCli.cancelUpdate(operationId)
      } catch (error) {
        console.warn(
          'SkillUpdatesControl: backend cancellation could not be confirmed',
          error,
        )
      }
    }
  }, [onClosed])

  const close = useCallback((): void => {
    if (!stateRef.current.open || stateRef.current.runState !== 'idle') return
    setState((current) => ({ ...current, open: false }))
    onClosed()
  }, [onClosed])

  return { state, startCheck, runUpdate, cancelCheck, close }
}

/**
 * Merge a mutation outcome back into the check results the user is inspecting.
 *
 * A single-skill update returns only that skill's terminal result. Replacing
 * the whole outcome with it would make every other checked row vanish from the
 * dialog exactly when the user needs to decide what to do next, so rows not
 * touched by the mutation keep their last check status.
 *
 * @param previous - Outcome currently displayed in the dialog.
 * @param mutation - Terminal outcome for the selected mutation subset.
 * @returns The mutation's run-level status with per-item rows merged by lock key.
 * @example
 * mergeMutationOutcome(checkOutcome, singleUpdateOutcome)
 */
function mergeMutationOutcome(
  previous: SkillUpdateOutcome | null,
  mutation: SkillUpdateOutcome,
  selectedNames: readonly string[],
): SkillUpdateOutcome {
  if (!previous) return mutation
  const replacements = new Map(
    mutation.results.map((result) => [result.name, result]),
  )
  const merged = previous.results.map((result) => {
    const replacement = replacements.get(result.name)
    if (replacement) return replacement
    // Omission is the backend's exact-key way of saying the selection no
    // longer exists; never leave its stale Update action clickable.
    if (mutation.success && selectedNames.includes(result.name)) {
      return {
        ...result,
        status: 'skipped' as const,
        userMessage: `"${result.name}" is no longer installed. Run the check again before retrying.`,
      }
    }
    return result
  })
  for (const result of mutation.results) {
    if (!previous.results.some((existing) => existing.name === result.name)) {
      merged.push(result)
    }
  }
  return { ...mutation, results: merged }
}

/**
 * Format the count summary shown in the dialog description after a check.
 * @param outcome - Terminal update-check outcome.
 * @returns Concise status-count sentence for the checked lock entries.
 * @example
 * summarizeOutcome({ results: [{ name: 'a', status: 'current' }] })
 */
function summarizeOutcome(outcome: SkillUpdateOutcome): string {
  if (outcome.results.length === 0) {
    return outcome.success
      ? 'No updateable installed skills were found.'
      : 'Could not check installed skills.'
  }
  const counts = {
    updated: 0,
    available: 0,
    current: 0,
    attention: 0,
    failed: 0,
  }
  for (const result of outcome.results) {
    if (result.status === 'updated') counts.updated += 1
    if (result.status === 'update-available') counts.available += 1
    if (result.status === 'current') counts.current += 1
    if (result.status === 'skipped' || result.status === 'missing-upstream') {
      counts.attention += 1
    }
    if (result.status === 'failed') counts.failed += 1
  }
  const parts: string[] = []
  if (counts.updated > 0) {
    parts.push(`${counts.updated} updated`)
  }
  if (counts.available > 0) {
    parts.push(
      `${counts.available} ${counts.available === 1 ? 'update' : 'updates'} available`,
    )
  }
  if (counts.current > 0) parts.push(`${counts.current} current`)
  if (counts.attention > 0) {
    parts.push(
      `${counts.attention} need${counts.attention === 1 ? 's' : ''} manual attention`,
    )
  }
  if (counts.failed > 0) parts.push(`${counts.failed} failed`)
  return `${parts.join('; ')}.`
}

/**
 * Row rendering one per-skill update result.
 * @param result - Per-item terminal result returned by the update backend.
 * @param disabled - Whether an update/check mutation is already in flight.
 * @param onUpdate - Starts the mutating update for this one lock key.
 * @example
 * <UpdateResultRow result={{ name: 'alpha', status: 'current' }} disabled={false} onUpdate={() => {}} />
 */
function UpdateResultRow({
  result,
  disabled,
  onUpdate,
}: {
  result: SkillUpdateItemResult
  disabled: boolean
  onUpdate: (skillNames: string[]) => void
}): React.ReactElement {
  const presentation = STATUS_PRESENTATION[result.status]
  return (
    <div className="flex min-h-12 items-center gap-3 rounded-md border border-border/60 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {result.name}
          </span>
          <Badge
            variant={presentation.variant}
            className="shrink-0 text-[11px]"
          >
            {presentation.label}
          </Badge>
        </div>
        {result.userMessage ? (
          <p className="mt-1 text-xs break-words text-muted-foreground">
            {result.userMessage}
          </p>
        ) : null}
      </div>
      {result.status === 'update-available' ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled}
          aria-label={`Update ${result.name}`}
          onClick={() => onUpdate([result.name])}
        >
          <Download aria-hidden="true" />
          Update
        </Button>
      ) : null}
    </div>
  )
}

/**
 * Marketplace header button and modal for checking installed skills for updates.
 *
 * The check is explicitly non-mutating (`dryRun: true`) so users can inspect
 * availability before any canonical copy, agent slot, or lock entry changes.
 * Update actions then rerun the backend's authoritative mutation path for the
 * exact selected lock keys.
 *
 * @example
 * <SkillUpdatesControl />
 */
export const SkillUpdatesControl =
  function SkillUpdatesControl(): React.ReactElement {
    const triggerRef = useRef<HTMLButtonElement>(null)
    const restoreTriggerFocus = useCallback((): void => {
      // Focus must move after React has unmounted the dialog; doing it in the
      // same event turn can be undone by Radix's focus trap.
      window.requestAnimationFrame(() => triggerRef.current?.focus())
    }, [])
    const { state, startCheck, runUpdate, cancelCheck, close } =
      useSkillUpdates({ onClosed: restoreTriggerFocus })
    const busy = state.runState !== 'idle'
    const results = state.outcome?.results ?? []
    const availableNames = results
      .filter((result) => result.status === 'update-available')
      .map((result) => result.name)
    const needsRecheck =
      Boolean(state.error) ||
      results.some(
        (result) =>
          result.status === 'skipped' ||
          result.status === 'missing-upstream' ||
          result.status === 'failed',
      )

    const handleOpenChange = (nextOpen: boolean): void => {
      if (!nextOpen) close()
    }

    const handlePrimaryUpdate = (): void => {
      void runUpdate(availableNames)
    }

    return (
      <>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void startCheck()}
        >
          {state.runState === 'checking' ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw aria-hidden="true" />
          )}
          Check for updates
        </Button>
        <Dialog open={state.open} onOpenChange={handleOpenChange}>
          <DialogContent
            className="sm:max-w-2xl"
            hideCloseButton={busy}
            data-testid="skill-updates-dialog"
          >
            <DialogHeader>
              <DialogTitle>Skill updates</DialogTitle>
              <DialogDescription>
                {state.runState === 'checking'
                  ? 'Checking installed skills without changing files or the lock.'
                  : state.runState === 'updating'
                    ? 'Applying the selected updates. This can take a moment.'
                    : state.outcome
                      ? summarizeOutcome(state.outcome)
                      : 'Check installed skills for upstream updates.'}
              </DialogDescription>
            </DialogHeader>

            {state.runState === 'checking' || state.runState === 'updating' ? (
              <div
                role="status"
                aria-live="polite"
                className="flex min-h-28 flex-col items-center justify-center gap-3 rounded-md border border-border/60 bg-muted/20 px-4 py-6 text-center"
              >
                <Loader2
                  className="size-5 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">
                    {state.progress?.message ??
                      (state.runState === 'checking'
                        ? 'Checking for updates…'
                        : 'Updating skills…')}
                  </p>
                  {typeof state.progress?.percent === 'number' ? (
                    <p className="text-xs text-muted-foreground">
                      {state.progress.percent}%
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            {state.error ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                <AlertCircle
                  className="mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                <span>{state.error}</span>
              </div>
            ) : null}

            {state.runState === 'idle' && state.outcome ? (
              results.length === 0 ? (
                <div className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border px-4 py-6 text-center">
                  {state.error ? (
                    <AlertCircle
                      className="size-5 text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : (
                    <CheckCircle2
                      className="size-5 text-muted-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <p className="text-sm text-muted-foreground">
                    {state.error
                      ? 'Update status is unavailable until the problem above is resolved.'
                      : 'Install skills globally before checking for updates.'}
                  </p>
                </div>
              ) : (
                <ScrollArea className="max-h-80 pr-3">
                  <div className="space-y-2">
                    {results.map((result) => (
                      <UpdateResultRow
                        key={result.name}
                        result={result}
                        disabled={busy}
                        onUpdate={(skillNames) => void runUpdate(skillNames)}
                      />
                    ))}
                  </div>
                </ScrollArea>
              )
            ) : null}

            <DialogFooter>
              {state.runState === 'checking' ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void cancelCheck()}
                >
                  Cancel check
                </Button>
              ) : null}
              {state.runState === 'idle' ? (
                <Button type="button" variant="outline" onClick={close}>
                  Close
                </Button>
              ) : null}
              {state.runState === 'idle' && needsRecheck ? (
                <Button
                  type="button"
                  variant={availableNames.length > 0 ? 'outline' : 'default'}
                  onClick={() => void startCheck()}
                >
                  <RefreshCw aria-hidden="true" />
                  {state.error ? 'Retry check' : 'Check again'}
                </Button>
              ) : null}
              {state.runState === 'idle' && availableNames.length > 0 ? (
                <Button
                  type="button"
                  onClick={handlePrimaryUpdate}
                  disabled={busy}
                >
                  <Download aria-hidden="true" />
                  Update all ({availableNames.length})
                </Button>
              ) : null}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    )
  }
