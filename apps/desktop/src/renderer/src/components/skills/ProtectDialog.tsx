import {
  Loader2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react'
import type React from 'react'
import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'

import { DestructiveConfirmDialog } from '@/renderer/src/components/shared/DestructiveConfirmDialog'
import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { useOpenFolder } from '@/renderer/src/hooks/useOpenFolder'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  closeProtectDialog,
  openProtectDialog,
  selectProtectionByName,
  selectProtectionRecords,
  type ProtectionFolder,
  type SkillProtection,
} from '@/renderer/src/redux/slices/protectionSlice'
import { refreshAllDataAndWait } from '@/renderer/src/redux/thunks'
import { pluralize } from '@/renderer/src/utils/pluralize'
import {
  PROTECT_BACKUP_RETENTION_DAYS,
  PROTECT_NEWER_VERSION_LIMIT,
} from '@/shared/constants'
import type {
  BackupVersion,
  BackupVersionId,
  ProtectionActionResult,
  ProtectionStatus,
} from '@/shared/protection'
import type { AbsolutePath, SkillName } from '@/shared/types'

import { describeCallError, formatBackupTime } from './protectionCopy'

/** What the dialog shows: one skill with its folders, however it was opened. */
interface ProtectView {
  skillName: SkillName
  state: SkillProtection['state'] | 'missing'
  folders: ProtectionFolder[]
}

/**
 * Explains Protect and runs its actions: Protect, Repair, Restore and Unprotect.
 * The shield on a card, the Tree view menu and the notices above the list open it
 * through `protectionSlice`. MainContent mounts it once.
 * @returns The open dialog, or null.
 * @example <ProtectDialog />
 */
export const ProtectDialog =
  function ProtectDialog(): React.ReactElement | null {
    const dispatch = useAppDispatch()
    const target = useAppSelector((state) => state.protection.dialogTarget)
    const protection = useAppSelector((state) =>
      // target?.kind is 'record' | 'skill' | 'delete-backups' | undefined.
      match(target)
        .with({ kind: 'skill' }, (target) =>
          selectProtectionByName(state).get(target.name),
        )
        .with(
          null,
          { kind: 'record' },
          { kind: 'delete-backups' },
          () => undefined,
        )
        .exhaustive(),
    )
    const record = useAppSelector((state) =>
      // target is ProtectDialogTarget | null.
      match(target)
        .with({ kind: P.union('record', 'delete-backups') }, (target) =>
          selectProtectionRecords(state).find(({ id }) => id === target.id),
        )
        .with(null, { kind: 'skill' }, () => undefined)
        .exhaustive(),
    )
    const damagedRecord = useAppSelector((state) =>
      // target?.kind is 'record' | 'skill' | 'delete-backups' | undefined.
      match(target)
        .with({ kind: 'delete-backups' }, (target) =>
          state.protection.unreadableRecords.find(({ id }) => id === target.id),
        )
        .with(null, { kind: 'record' }, { kind: 'skill' }, () => undefined)
        .exhaustive(),
    )
    // The subject can vanish while the dialog is open, for example when another
    // program deletes the skill. Then nothing is left to ask about.
    const isGone = target !== null && !protection && !record && !damagedRecord
    useCycleEffect(() => {
      // isGone is boolean.
      match(isGone)
        .with(true, () => {
          dispatch(closeProtectDialog())
        })
        .with(false, () => undefined)
        .exhaustive()
    }, [isGone, dispatch])

    // target is ProtectDialogTarget | null, isGone is boolean.
    return match([target, isGone])
      .with([null, P._], [P.nonNullable, true], () => null)
      .with([P.nonNullable, false], ([target]) => {
        // target.kind is 'record' | 'skill' | 'delete-backups'.
        return match(target)
          .with({ kind: 'delete-backups' }, (target) => (
            <DeleteBackupsDialog
              key={target.id}
              id={target.id}
              name={record?.skillName ?? target.id}
              versionCount={record?.versions.length ?? null}
              hasRescuedFiles={record?.rescuedPath !== undefined}
            />
          ))
          .with({ kind: 'record' }, { kind: 'skill' }, (target) => {
            // record is ProtectionStatus | undefined.
            const view: ProtectView | null =
              target.kind === 'skill' && protection
                ? { skillName: target.name, ...protection }
                : match(record)
                    .with(P.nonNullable, (record) => ({
                      skillName: record.skillName,
                      state: record.state,
                      folders: [{ path: record.path, record }],
                    }))
                    .with(undefined, () => null)
                    .exhaustive()
            return (
              view && <ProtectDialogContent key={view.skillName} view={view} />
            )
          })
          .exhaustive()
      })
      .exhaustive()
  }

/**
 * Give the focus back to what opened a dialog. After a restore or a delete that
 * control can be gone, and then the list area takes the focus.
 */
function focusAfterClose(opener: Element | null): void {
  const target =
    opener instanceof HTMLElement && opener.isConnected
      ? opener
      : document.querySelector<HTMLElement>('#main-content')
  target?.focus()
}

/** Icon, title and first sentence for each state. */
function describeView({ skillName, state, folders }: ProtectView): {
  icon: LucideIcon
  iconClass: string
  title: string
  description: string
} {
  // state is ProtectionState.
  return match(state)
    .with('unprotected', () => ({
      icon: Shield,
      iconClass: 'text-foreground',
      title: `Protect ${skillName}?`,
      description:
        'For skills you wrote yourself. A downloaded skill can be downloaded again.',
    }))
    .with('protected', () => ({
      icon: ShieldCheck,
      iconClass: 'text-foreground',
      title: `${skillName} is protected`,
      description:
        'Deletion is blocked, also from Terminal and AI agents. You can still edit its files. To add, rename or remove a file, unprotect the skill first.',
    }))
    .with('partly-protected', () => ({
      icon: ShieldCheck,
      iconClass: 'text-foreground',
      title: `${skillName} is protected in part`,
      description: `This skill has ${folders.length} folders, and not all of them are protected. In this app, Delete and Unlink stay blocked for the whole skill.`,
    }))
    .with('needs-repair', () => ({
      icon: ShieldAlert,
      iconClass: 'text-needs-review',
      title: `${skillName} needs repair`,
      description:
        'The folder permissions changed, or a restore did not finish. Until you press Repair, another program can delete this skill, and no new backup is saved.',
    }))
    .with('missing', () => ({
      icon: ShieldAlert,
      iconClass: 'text-needs-review',
      title: `${skillName} is missing`,
      description:
        'Its folder is gone. Restore brings back the files of the backup you pick, and the agent links.',
    }))
    .exhaustive()
}

/** One dialog for one skill. Keeps what was on screen while an action runs. */
function ProtectDialogContent({
  view: latestView,
}: {
  view: ProtectView
}): React.ReactElement {
  const dispatch = useAppDispatch()
  const opener = useRef<Element | null>(null)
  // While an action runs, the store already moves on to the next state. The
  // dialog must not turn into "Protect rex?" in the moment before it closes.
  const [running, setRunning] = useState<{
    view: ProtectView
    label: string
  } | null>(null)
  const [errorByPath, setErrorByPath] = useState<
    ReadonlyMap<AbsolutePath, string>
  >(new Map())

  const view = running?.view ?? latestView
  const { icon: Icon, iconClass, title, description } = describeView(view)
  const isUnprotected = view.state === 'unprotected'

  const close = (): void => {
    // running is { view: ProtectView; label: string; } | null.
    match(running)
      .with(null, () => {
        dispatch(closeProtectDialog())
      })
      .with(P.nonNullable, () => undefined)
      .exhaustive()
  }

  /** Run an action, wait until the list knows the new state, then close or show the errors. */
  const run = async (
    label: string,
    action: () => Promise<Map<AbsolutePath, string>>,
    successMessage: { title: string; description?: string },
    errorPath: AbsolutePath = view.folders[0].path,
  ): Promise<void> => {
    setRunning({ view, label })
    // A call that breaks before the main process answers is an error like any
    // other. Without this the dialog would stay busy for ever.
    const errors = await action().catch(
      (error: unknown) => new Map([[errorPath, describeCallError(error)]]),
    )
    await refreshAllDataAndWait(dispatch)
    setErrorByPath(errors)
    if (errors.size > 0) {
      setRunning(null)
      return
    }
    dispatch(closeProtectDialog())
    toast.success(successMessage.title, {
      description: successMessage.description,
    })
  }

  const protect = async (paths: AbsolutePath[]): Promise<void> =>
    run(
      'Protecting…',
      async () => {
        const { items } = await window.electron.protection.protect({ paths })
        return new Map(
          items.flatMap(({ path, error }) =>
            // error is string | undefined.
            match(error)
              .returnType<
                [AbsolutePath, string] | readonly [AbsolutePath, string][]
              >()
              .with(undefined, '', () => [])
              .with(P.string, (error) => [[path, error]])
              .exhaustive(),
          ),
        )
      },
      { title: `${view.skillName} is protected` },
    )

  const runOnRecord = async (
    label: string,
    path: AbsolutePath,
    action: () => Promise<ProtectionActionResult>,
    successMessage: { title: string; description?: string },
  ): Promise<void> =>
    run(
      label,
      async () => {
        const result = await action()
        return new Map(
          // result.ok is boolean.
          match(result)
            .returnType<
              Iterable<readonly [AbsolutePath, string]> | null | undefined
            >()
            .with({ ok: true }, () => [])
            .with({ ok: false }, (result) => [[path, result.message]])
            .exhaustive(),
        )
      },
      successMessage,
      path,
    )

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100vh-2rem)] max-w-md overflow-y-auto"
        hideCloseButton={running !== null}
        onOpenAutoFocus={() => {
          opener.current = document.activeElement
        }}
        onCloseAutoFocus={(event) => {
          // No DialogTrigger exists, so Radix would leave the focus on <body>.
          event.preventDefault()
          focusAfterClose(opener.current)
        }}
      >
        <DialogHeader>
          <div className="flex items-start gap-2 pr-6">
            <Icon
              className={`mt-0.5 h-5 w-5 shrink-0 ${iconClass}`}
              aria-hidden="true"
            />
            <DialogTitle className="min-w-0 leading-snug break-words">
              {title}
            </DialogTitle>
          </div>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        {
          // isUnprotected is boolean.
          match(isUnprotected)
            .with(true, () => <ProtectExplanation />)
            .with(false, () => null)
            .exhaustive()
        }

        <div className="space-y-3">
          {view.folders.map((folder) => (
            <FolderSection
              key={folder.path}
              folder={folder}
              isOnly={view.folders.length === 1}
              canProtect={!isUnprotected}
              isBusy={running !== null}
              error={errorByPath.get(folder.path)}
              onProtect={() => void protect([folder.path])}
              onRepair={({ id }) =>
                void runOnRecord(
                  'Repairing…',
                  folder.path,
                  async () => window.electron.protection.repair({ id }),
                  { title: `${view.skillName} is protected again` },
                )
              }
              onRestore={({ id }, versionId) =>
                void runOnRecord(
                  'Restoring…',
                  folder.path,
                  async () =>
                    window.electron.protection.restore({ id, versionId }),
                  { title: `${view.skillName} is restored` },
                )
              }
              onUnprotect={({ id, state }) => {
                // The backups are the only copy of a missing skill, so ask first.
                // state is ProtectionState.
                return match(state)
                  .with('missing', () => {
                    dispatch(openProtectDialog({ kind: 'delete-backups', id }))
                    return
                  })
                  .with('protected', 'needs-repair', () => {
                    void runOnRecord(
                      'Unprotecting…',
                      folder.path,
                      async () => window.electron.protection.unprotect({ id }),
                      {
                        title: `${view.skillName} is no longer protected`,
                        description: `Its backups are kept for ${PROTECT_BACKUP_RETENTION_DAYS} days. Protect it again to see them.`,
                      },
                    )
                  })
                  .exhaustive()
              }}
            />
          ))}
        </div>

        {
          // isUnprotected is boolean.
          match(isUnprotected)
            .with(true, () => (
              <p className="text-xs text-muted-foreground">
                Protect prevents accidents. It does not stop{' '}
                <code className="font-mono">sudo</code>, a program that changes
                the folder permissions first, or moving the whole skills folder
                away.
              </p>
            ))
            .with(false, () => null)
            .exhaustive()
        }

        <DialogFooter className="items-center gap-2 sm:space-x-0">
          {
            // running is { view: ProtectView; label: string; } | null.
            match(running)
              .with(P.nonNullable, (running) => (
                <span
                  role="status"
                  className="mr-auto flex items-center gap-2 text-sm text-muted-foreground"
                >
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    aria-hidden="true"
                  />
                  {running.label}
                </span>
              ))
              .with(null, () => null)
              .exhaustive()
          }
          <Button variant="outline" onClick={close} disabled={running !== null}>
            {
              // isUnprotected is boolean.
              match(isUnprotected)
                .with(true, () => 'Cancel')
                .with(false, () => 'Done')
                .exhaustive()
            }
          </Button>
          {
            // isUnprotected is boolean.
            match(isUnprotected)
              .with(true, () => (
                <Button
                  disabled={running !== null}
                  onClick={() =>
                    void protect(view.folders.map(({ path }) => path))
                  }
                >
                  Protect
                </Button>
              ))
              .with(false, () => null)
              .exhaustive()
          }
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The three things a user has to know before they press Protect. */
function ProtectExplanation(): React.ReactElement {
  return (
    <ul className="list-disc space-y-1.5 pl-4 text-sm text-muted-foreground marker:text-muted-foreground/60">
      <li>
        <strong className="font-medium text-foreground">Blocks deletion</strong>
        , also from Terminal and AI agents. Finder asks for your password first.
      </li>
      <li>
        <strong className="font-medium text-foreground">
          Keeps backups on this Mac
        </strong>
        : the first version and the {PROTECT_NEWER_VERSION_LIMIT} newest ones,
        saved when you open or return to Skills Desktop. Restore one if the
        skill is deleted or overwritten. Changes made after the last save are
        not in it.
      </li>
      <li>
        <strong className="font-medium text-foreground">
          You can still edit its files.
        </strong>{' '}
        To add, rename or remove a file, unprotect the skill first.
      </li>
    </ul>
  )
}

interface FolderSectionProps {
  folder: ProtectionFolder
  /** With one folder the title already says its state. */
  isOnly: boolean
  /** Offer Protect for this folder alone; the footer offers it for all. */
  canProtect: boolean
  isBusy: boolean
  error: string | undefined
  onProtect: () => void
  onRepair: (record: ProtectionStatus) => void
  onRestore: (record: ProtectionStatus, versionId: BackupVersionId) => void
  onUnprotect: (record: ProtectionStatus) => void
}

/** State word of one folder, for a skill that has several. */
const FOLDER_STATE_LABELS: Record<ProtectionStatus['state'], string> = {
  protected: 'Protected',
  'needs-repair': 'Needs repair',
  missing: 'Missing',
}

/** One folder of the skill: where it is, its backups and what can be done with it. */
function FolderSection({
  folder: { path, record },
  isOnly,
  canProtect,
  isBusy,
  error,
  onProtect,
  onRepair,
  onRestore,
  onUnprotect,
}: FolderSectionProps): React.ReactElement {
  // A missing skill has one likely answer. A present one needs a choice, so that
  // no click replaces files by accident.
  const { revealInFinder } = useOpenFolder()
  const rescuedPath = record?.rescuedPath
  const [pickedId, setPickedId] = useState<BackupVersionId | null>(
    record?.state === 'missing' ? (record.versions[0]?.id ?? null) : null,
  )
  const picked = record?.versions.find(({ id }) => id === pickedId)

  return (
    <section
      aria-label={path}
      className="space-y-3 rounded-md border border-border bg-muted/40 p-3"
    >
      <div className="space-y-0.5">
        {
          // isOnly is boolean, record is ProtectionStatus | null, canProtect is boolean.
          match([isOnly, record, canProtect])
            .with([true, P._, P._], [false, null, false], () => null)
            .with([false, P.nonNullable, P._], [false, null, true], () => (
              <p className="text-xs font-medium text-foreground">
                {
                  // record is ProtectionStatus | null.
                  match(record)
                    .with(
                      P.nonNullable,
                      (record) => FOLDER_STATE_LABELS[record.state],
                    )
                    .with(null, () => 'Not protected')
                    .exhaustive()
                }
              </p>
            ))
            .exhaustive()
        }
        <p className="font-mono text-xs break-words text-muted-foreground">
          {path}
        </p>
      </div>

      {
        // record is ProtectionStatus | null.
        match(record)
          .with(P.nonNullable, (record) => (
            <BackupList
              record={record}
              pickedId={pickedId}
              isDisabled={isBusy}
              onPick={(id) => setPickedId(id)}
            />
          ))
          .with(null, () => null)
          .exhaustive()
      }

      {rescuedPath ? (
        <div className="space-y-1.5 text-sm text-muted-foreground">
          <p>
            A restore was cut off. Files that are in no backup were kept in
            their own folder.
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void revealInFinder(rescuedPath)}
          >
            Reveal in Finder
          </Button>
        </div>
      ) : null}

      {record?.saveError ? (
        <p className="text-sm text-needs-review">
          The last change could not be saved as a backup: {record.saveError}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {
        // record is ProtectionStatus | null.
        // canProtect is boolean.
        match(record)
          .with(P.nonNullable, (record) => (
            <div className="flex flex-wrap items-center gap-2">
              {
                // record.state is ProtectionState.
                match(record.state)
                  .with('needs-repair', () => (
                    <Button
                      size="sm"
                      disabled={isBusy}
                      onClick={() => onRepair(record)}
                    >
                      Repair
                    </Button>
                  ))
                  .with('protected', 'missing', () => null)
                  .exhaustive()
              }
              <Button
                size="sm"
                // record.state is ProtectionState.
                variant={match(record.state)
                  .returnType<
                    | 'link'
                    | 'default'
                    | 'destructive'
                    | 'outline'
                    | 'secondary'
                    | 'ghost'
                    | null
                    | undefined
                  >()
                  .with('missing', () => 'default')
                  .with('protected', 'needs-repair', () => 'outline')
                  .exhaustive()}
                disabled={isBusy || !picked}
                onClick={() => picked && onRestore(record, picked.id)}
              >
                Restore
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                disabled={isBusy}
                onClick={() => onUnprotect(record)}
              >
                Unprotect
              </Button>
            </div>
          ))
          .with(null, () =>
            match(canProtect)
              .with(true, () => (
                <Button size="sm" disabled={isBusy} onClick={onProtect}>
                  Protect
                </Button>
              ))
              .with(false, () => null)
              .exhaustive(),
          )
          .exhaustive()
      }
    </section>
  )
}

interface BackupListProps {
  record: ProtectionStatus
  pickedId: BackupVersionId | null
  isDisabled: boolean
  onPick: (id: BackupVersionId) => void
}

/** The saved versions of one folder as a radio list, newest first. */
function BackupList({
  record,
  pickedId,
  isDisabled,
  onPick,
}: BackupListProps): React.ReactElement {
  const groupName = useId()
  const { versions, state, checkedAt, saveError } = record
  // After a failed save the newest backup is older than the files on the disk.
  const isUpToDate = state === 'protected' && saveError === undefined
  return (
    <fieldset disabled={isDisabled} className="min-w-0 space-y-1">
      <legend className="flex w-full items-baseline justify-between gap-3 text-xs">
        <span className="font-medium text-foreground">Backups</span>
        <span className="text-muted-foreground">
          Last checked {formatBackupTime(checkedAt)}
        </span>
      </legend>
      {
        // versions is BackupVersion[].
        match(versions)
          .with([], () => (
            <p className="text-sm text-muted-foreground">
              No complete backup yet. Press Repair to save one.
            </p>
          ))
          .with([P._, ...P.array()], () =>
            versions.map((version, index) => (
              <label
                key={version.id}
                className="flex h-7 cursor-pointer items-center gap-2 rounded-sm px-1.5 text-sm hover:bg-foreground/5 has-[:checked]:bg-foreground/10 has-[:disabled]:cursor-default has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-ring"
              >
                <input
                  type="radio"
                  name={groupName}
                  checked={pickedId === version.id}
                  onChange={() => onPick(version.id)}
                  className="size-3.5 shrink-0 appearance-none rounded-full border border-muted-foreground outline-none checked:border-4 checked:border-primary"
                />
                <span className="tabular-nums">
                  {formatBackupTime(version.savedAt)}
                </span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {describeVersion(version, index, isUpToDate)}
                </span>
              </label>
            )),
          )
          .exhaustive()
      }
      {
        // versions is BackupVersion[], state is ProtectionState.
        match([versions, state])
          .with(
            [[P._, ...P.array()], P.union('protected', 'needs-repair')],
            () => (
              <p className="pt-1 text-xs text-muted-foreground">
                Restore saves the current files first, so you can go back.
              </p>
            ),
          )
          .with([[], P._], [[P._, ...P.array()], 'missing'], () => null)
          .exhaustive()
      }
    </fieldset>
  )
}

/** Note next to a version: the newest one of a protected folder is what is on the disk. */
function describeVersion(
  { isFirst }: BackupVersion,
  index: number,
  isUpToDate: boolean,
): string {
  const notes = [
    ...(index === 0
      ? [
          // isUpToDate is boolean.
          match(isUpToDate)
            .with(true, () => 'Current files')
            .with(false, () => 'Newest')
            .exhaustive(),
        ]
      : []),
    // isFirst is boolean.
    ...match(isFirst)
      .with(true, () => ['First version'])
      .with(false, () => [])
      .exhaustive(),
  ]
  return notes.join(' · ')
}

/**
 * Asks before backups are deleted for good. Opened for a missing skill, whose
 * backups are the only copy, and for a damaged record.
 */
function DeleteBackupsDialog({
  id,
  name,
  versionCount,
  hasRescuedFiles,
}: {
  id: ProtectionStatus['id']
  name: string
  /** null for a damaged record, whose versions the app does not know. */
  versionCount: number | null
  /** A restore was cut off, and files that are in no backup go away as well. */
  hasRescuedFiles: boolean
}): React.ReactElement {
  const dispatch = useAppDispatch()
  const [isDeleting, setIsDeleting] = useState(false)
  // Read before the dialog takes the focus, to give it back on Cancel.
  const [opener] = useState(() => document.activeElement)

  const confirm = async (): Promise<void> => {
    setIsDeleting(true)
    const result = await window.electron.protection
      .deleteBackups({ id })
      .catch((error: unknown) => ({
        ok: false as const,
        message: describeCallError(error),
      }))
    await refreshAllDataAndWait(dispatch)
    dispatch(closeProtectDialog())
    // result.ok is boolean.
    match(result)
      .with({ ok: true }, () => {
        toast.success(`Deleted the backups of ${name}`)
      })
      .with({ ok: false }, (result) => {
        toast.error('Could not delete the backups', {
          description: result.message,
        })
      })
      .exhaustive()
  }

  return (
    <DestructiveConfirmDialog
      open
      onClose={() => {
        // isDeleting is boolean.
        match(isDeleting)
          .with(false, () => {
            dispatch(closeProtectDialog())
          })
          .with(true, () => undefined)
          .exhaustive()
      }}
      onConfirm={() => void confirm()}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        focusAfterClose(opener)
      }}
      loading={isDeleting}
      title="Delete backups?"
      // versionCount is number | null.
      description={match(versionCount)
        .with(null, () => (
          <>
            The record of <strong>{name}</strong> is damaged, so the app cannot
            restore from it. Its folder may still hold copies of your files.
            Look at it in Finder first. This cannot be undone.
          </>
        ))
        .with(P.nonNullable, (versionCount) => (
          <>
            <strong>{name}</strong> is missing, and its {versionCount}{' '}
            {pluralize(versionCount, 'backup')} may be the only copy.{' '}
            {hasRescuedFiles
              ? 'Files that a cut-off restore kept, and that are in no backup, are deleted too. '
              : ''}
            Its protection ends, and this cannot be undone.
          </>
        ))
        .exhaustive()}
      confirmLabel="Delete backups"
      loadingLabel="Deleting…"
    />
  )
}
