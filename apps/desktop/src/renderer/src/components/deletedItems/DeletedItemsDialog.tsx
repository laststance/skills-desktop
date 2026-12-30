import {
  Check,
  CheckCircle,
  Loader2,
  Lock,
  Minus,
  Search,
  Trash2,
  Undo2,
} from 'lucide-react'
import type React from 'react'
import { useRef, useState, useTransition } from 'react'
import { match, P } from 'ts-pattern'

import { CopyButton } from '@/renderer/src/components/shared/CopyButton'
import { PathText } from '@/renderer/src/components/shared/PathText'
import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { Input } from '@/renderer/src/components/ui/input'
import { useRemainingMs } from '@/renderer/src/hooks/useRemainingMs'
import { cn } from '@/renderer/src/lib/utils'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  closeDeletedItems,
  selectDeletedItems,
  showDeletedItems,
  type DeletedItems,
  type DeletedItemsGroup,
} from '@/renderer/src/redux/slices/uiSlice'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type { RemovedEntry } from '@/shared/types'

import {
  describeDeletedItems,
  filterDeletedItems,
  getGroupOutcome,
} from './buildDeletedItems'
import { useUndoDelete } from './useUndoDelete'

/**
 * Shows every path of one finished delete, opened by `View` in its toast.
 * Mounted once in `App.tsx`; Redux holds the list, so any deletion toast can
 * open it.
 * @returns The dialog, or null while no list is open.
 * @example <DeletedItemsDialog />
 */
export function DeletedItemsDialog(): React.ReactElement | null {
  const deletedItems = useAppSelector(selectDeletedItems)
  // deletedItems is DeletedItems | null.
  return match(deletedItems)
    .with(P.nonNullable, (deletedItems) => (
      <OpenDialog deletedItems={deletedItems} />
    ))
    .with(null, () => null)
    .exhaustive()
}

/**
 * The open dialog. Separate from {@link DeletedItemsDialog} so the filter and
 * the copy feedback start fresh each time a list opens.
 * @param props - The list to show.
 * @returns Title, filter, red rows, kept and failed sections, and the footer.
 */
function OpenDialog({
  deletedItems,
}: {
  deletedItems: DeletedItems
}): React.ReactElement {
  const dispatch = useAppDispatch()
  const { undoDelete } = useUndoDelete()
  const [query, setQuery] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [isRestoring, startRestore] = useTransition()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const openerRef = useRef<Element | null>(null)

  const isUndoOffered = deletedItems.undo !== null && !deletedItems.restored
  const remainingMs = useRemainingMs(
    deletedItems.undo?.expiresAt ?? null,
    isRestoring || !isUndoOffered,
  )
  const canUndo = isUndoOffered && remainingMs > 0
  const headline = describeDeletedItems(
    deletedItems,
    isUndoOffered && !canUndo && !isRestoring,
  )

  const { groups, paths, kept, notDeleted, isEmpty } = filterDeletedItems(
    deletedItems,
    query,
  )
  const totalCount = deletedItems.groups.reduce(
    (count, group) => count + group.entries.length,
    0,
  )

  const handleClose = (): void => {
    // Closing mid-restore would hide which skills came back.
    // isRestoring is boolean.
    match(isRestoring)
      .with(false, () => {
        dispatch(closeDeletedItems())
      })
      .with(true, () => undefined)
      .exhaustive()
  }

  const handleUndo = (): void => {
    // canUndo is boolean, isRestoring is boolean.
    return match([canUndo, isRestoring])
      .with([false, P._], [true, true], () => undefined)
      .with([true, false], () => {
        setErrorMessage('')
        startRestore(async () => {
          const outcome = await undoDelete(deletedItems)
          // outcome.isDone is boolean.
          match(outcome)
            .with({ isDone: true }, (outcome) => {
              dispatch(showDeletedItems(outcome.deletedItems))
            })
            .with({ isDone: false }, (outcome) => {
              setErrorMessage(`Could not restore: ${outcome.message}`)
            })
            .exhaustive()
          // The Undo button is gone or disabled now, so give focus a stable place.
          titleRef.current?.focus()
        })
      })
      .exhaustive()
  }

  return (
    <Dialog open onOpenChange={handleClose}>
      <DialogContent
        className="flex max-h-[calc(100vh-48px)] max-w-168 flex-col gap-3"
        hideCloseButton={isRestoring}
        onOpenAutoFocus={(event) => {
          // On the title, so Return cannot press Undo by accident.
          event.preventDefault()
          openerRef.current = document.activeElement
          titleRef.current?.focus()
          // Sonner answers the blur of its View button by focusing what had
          // focus before it, so the first call can end up behind the dialog.
          titleRef.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // The toast with the View button may have gone while the list was open.
          const opener = openerRef.current
          if (
            opener instanceof HTMLElement &&
            opener.isConnected &&
            opener !== document.body
          ) {
            opener.focus()
            return
          }
          // The skill details can be open behind the list and block the page.
          const target =
            document.querySelector<HTMLElement>(
              '[role="dialog"][data-state="open"]',
            ) ?? document.querySelector<HTMLElement>('#main-content')
          target?.focus()
        }}
      >
        <DialogHeader className="pr-8">
          <div className="flex items-center gap-2">
            {
              // headline.tone is 'deleted' | 'restored'.
              match(headline.tone)
                .with('restored', () => (
                  <CheckCircle
                    className="h-5 w-5 shrink-0 text-success"
                    aria-hidden
                  />
                ))
                .with('deleted', () => (
                  <Trash2
                    className="h-5 w-5 shrink-0 text-destructive"
                    aria-hidden
                  />
                ))
                .exhaustive()
            }
            <DialogTitle
              ref={titleRef}
              tabIndex={-1}
              className="focus-visible:outline-none"
            >
              {headline.title}
            </DialogTitle>
          </div>
          <DialogDescription>{headline.summary}</DialogDescription>
        </DialogHeader>

        <div className="relative shrink-0">
          <Search
            className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            aria-label="Filter paths"
            placeholder="Filter paths"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 pl-8 pr-24"
          />
          {query.trim() !== '' && (
            <span
              role="status"
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs tabular-nums text-muted-foreground"
            >
              {paths.length} of {totalCount}
            </span>
          )}
        </div>

        {
          // isEmpty is boolean.
          match(isEmpty)
            .with(true, () => (
              <div className="flex min-h-35 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                <p>No paths match “{query.trim()}”</p>
                <Button variant="ghost" size="sm" onClick={() => setQuery('')}>
                  Clear
                </Button>
              </div>
            ))
            .with(false, () => (
              <>
                {
                  // groups is { group: DeletedItemsGroup; entries: RemovedEntry[]; }[].
                  match(groups)
                    .with([P._, ...P.array()], () => (
                      <div
                        data-testid="deleted-items-list"
                        className="overflow-y-auto rounded-md border"
                      >
                        {groups.map(({ group, entries }) => (
                          <DeletedGroup
                            // Agents, skills and the orphan group never share a label.
                            key={group.tombstoneId ?? group.label}
                            deletedItems={deletedItems}
                            group={group}
                            entries={entries}
                          />
                        ))}
                      </div>
                    ))
                    .with([], () => null)
                    .exhaustive()
                }
                {kept.length + notDeleted.length > 0 && (
                  <div className="max-h-[25vh] shrink-0 space-y-2 overflow-y-auto">
                    {
                      // notDeleted is { label: string; message: string; }[].
                      match(notDeleted)
                        .with([P._, ...P.array()], () => (
                          <OtherPaths
                            title={`${notDeleted.length} not deleted`}
                          >
                            {notDeleted.map(({ label, message }) => (
                              <li key={label}>
                                <PathText path={label} />
                                <p className="break-words text-destructive">
                                  {message}
                                </p>
                              </li>
                            ))}
                          </OtherPaths>
                        ))
                        .with([], () => null)
                        .exhaustive()
                    }
                    {
                      // kept is AbsolutePath[].
                      match(kept)
                        .with([P._, ...P.array()], () => (
                          <OtherPaths
                            icon={<Lock className="h-3 w-3" aria-hidden />}
                            title={`Kept ${kept.length} protected ${pluralize(kept.length, 'item')}`}
                          >
                            {kept.map((path) => (
                              <li key={path}>
                                <PathText path={path} />
                              </li>
                            ))}
                          </OtherPaths>
                        ))
                        .with([], () => null)
                        .exhaustive()
                    }
                  </div>
                )}
              </>
            ))
            .exhaustive()
        }

        <p
          role="alert"
          className="shrink-0 break-words text-sm text-destructive empty:hidden"
        >
          {errorMessage}
        </p>

        <div className="flex shrink-0 items-center gap-2">
          <CopyButton
            // paths is AbsolutePath[].
            text={match(paths)
              .with([], () => null)
              .with([P._, ...P.array()], () => paths.join('\n'))
              .exhaustive()}
            failureMessage="Could not copy the paths"
            onSettled={(copyError) => setErrorMessage(copyError)}
          >
            Copy {paths.length} {pluralize(paths.length, 'path')}
          </CopyButton>
          <div className="flex-1" />
          {isUndoOffered && (canUndo || isRestoring) && (
            <>
              <span className="text-xs tabular-nums text-muted-foreground">
                {Math.ceil(remainingMs / 1_000)}s
              </span>
              <Button
                variant="outline"
                onClick={handleUndo}
                disabled={isRestoring}
              >
                {
                  // isRestoring is boolean.
                  match(isRestoring)
                    .with(true, () => (
                      <Loader2 className="animate-spin motion-reduce:animate-none" />
                    ))
                    .with(false, () => <Undo2 />)
                    .exhaustive()
                }
                {
                  // isRestoring is boolean.
                  match(isRestoring)
                    .with(true, () => 'Restoring…')
                    .with(false, () => 'Undo')
                    .exhaustive()
                }
              </Button>
            </>
          )}
          <Button onClick={handleClose} disabled={isRestoring}>
            Done
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * One agent folder or one skill: a sticky header and its red rows.
 * @param props - The list, the group, and the rows the filter leaves.
 * @returns A section whose rows are skipped by the browser while off screen.
 */
function DeletedGroup({
  deletedItems,
  group,
  entries,
}: {
  deletedItems: DeletedItems
  group: DeletedItemsGroup
  entries: RemovedEntry[]
}): React.ReactElement {
  const { failure, restoredPaths, reasons } = getGroupOutcome(
    deletedItems,
    group,
  )

  return (
    <section
      aria-label={group.label || 'Deleted paths'}
      className="[contain-intrinsic-size:auto_300px] [content-visibility:auto]"
    >
      {group.label !== '' && (
        <header className="sticky top-0 z-10 border-b bg-card px-3 py-1.5 text-control">
          <div className="flex items-baseline gap-2">
            <h3 className="min-w-0 truncate font-medium">{group.label}</h3>
            {group.folderPath && (
              <span
                className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
                title={group.folderPath}
              >
                {group.folderPath}
              </span>
            )}
            <span
              className={cn(
                'ml-auto shrink-0 text-xs font-medium tabular-nums',
                restoredPaths.size > 0 ? 'text-success' : 'text-destructive',
              )}
            >
              {restoredPaths.size > 0
                ? `${restoredPaths.size} restored`
                : `−${group.entries.length}`}
            </span>
          </div>
          {
            // group.note is string | undefined.
            match(group.note)
              .with(undefined, '', () => null)
              .with(P.string, (note) => (
                <p className="break-all text-xs text-muted-foreground">
                  {note}
                </p>
              ))
              .exhaustive()
          }
          {
            // failure is string | undefined.
            match(failure)
              .with(undefined, '', () => null)
              .with(P.string, (failure) => (
                <p className="break-words text-xs text-destructive">
                  {failure}
                </p>
              ))
              .exhaustive()
          }
        </header>
      )}
      <ul>
        {entries.map((entry) => (
          <DeletedRow
            key={entry.path}
            entry={entry}
            isRestored={restoredPaths.has(entry.path)}
            reason={reasons.get(entry.path)}
          />
        ))}
      </ul>
    </section>
  )
}

/**
 * One path with its state. Red means gone; a restored row loses the color.
 * @param props - The entry and what Undo said about it.
 * @returns A list item with icon, full path, kind and, if any, the reason.
 */
function DeletedRow({
  entry,
  isRestored,
  reason,
}: {
  entry: RemovedEntry
  isRestored: boolean
  /** Why this path alone did not come back. */
  reason: string | undefined
}): React.ReactElement {
  return (
    <li
      className={cn(
        'grid grid-cols-[14px_minmax(0,1fr)_auto] gap-x-2 px-3 py-1 text-xs transition-colors motion-reduce:transition-none',
        !isRestored && 'bg-destructive/13',
      )}
    >
      {
        // isRestored is boolean.
        match(isRestored)
          .with(true, () => (
            <Check className="mt-0.5 h-3.5 w-3.5 text-success" aria-hidden />
          ))
          .with(false, () => (
            <Minus
              className="mt-0.5 h-3.5 w-3.5 text-destructive"
              aria-hidden
            />
          ))
          .exhaustive()
      }
      <span className="min-w-0">
        <span className="sr-only">
          {
            // isRestored is boolean.
            match(isRestored)
              .with(true, () => 'Restored')
              .with(false, () => 'Deleted')
              .exhaustive()
          }{' '}
        </span>
        <PathText path={entry.path} />
      </span>
      <span
        // isRestored is boolean.
        className={match(isRestored)
          .with(true, () => 'text-success')
          .with(false, () => 'text-muted-foreground')
          .exhaustive()}
      >
        {
          // isRestored is boolean.
          match(isRestored)
            .with(true, () => 'Restored')
            .with(false, () => entry.kind)
            .exhaustive()
        }
      </span>
      {
        // reason is string | undefined.
        match(reason)
          .with(undefined, '', () => null)
          .with(P.string, (reason) => (
            <p className="col-start-2 col-end-4 break-words text-foreground">
              {reason}
            </p>
          ))
          .exhaustive()
      }
    </li>
  )
}

/**
 * Box for paths that are still on disk, below the red rows.
 * @param props - Heading, optional icon and list items.
 * @returns A titled section.
 */
function OtherPaths({
  title,
  icon,
  children,
}: {
  title: string
  icon?: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  return (
    <section
      aria-label={title}
      className="rounded-md border bg-muted/40 px-3 py-2 text-xs"
    >
      <h3 className="mb-1 flex items-center gap-1.5 font-medium">
        {icon}
        {title}
      </h3>
      <ul className="space-y-1">{children}</ul>
    </section>
  )
}
