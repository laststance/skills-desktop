import {
  Check,
  CheckCircle,
  Copy,
  Loader2,
  Lock,
  Minus,
  Search,
  Trash2,
  Undo2,
} from 'lucide-react'
import type React from 'react'
import { Fragment, useRef, useState, useTransition } from 'react'

import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { Input } from '@/renderer/src/components/ui/input'
import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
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
import { COPIED_FEEDBACK_DURATION_MS } from '@/shared/constants'
import type { RemovedEntry } from '@/shared/types'

import { describeDeletedItems, getGroupOutcome } from './buildDeletedItems'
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
  return deletedItems ? <OpenDialog deletedItems={deletedItems} /> : null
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

  const normalizedQuery = query.trim().toLowerCase()
  const matches = (text: string): boolean =>
    text.toLowerCase().includes(normalizedQuery)
  const totalCount = deletedItems.groups.reduce(
    (count, group) => count + group.entries.length,
    0,
  )
  const visibleGroups = deletedItems.groups
    .map((group) => ({
      group,
      entries: group.entries.filter((entry) => matches(entry.path)),
    }))
    .filter(({ entries }) => entries.length > 0)
  const visiblePaths = visibleGroups.flatMap(({ entries }) =>
    entries.map((entry) => entry.path),
  )
  const keptPaths = deletedItems.kept.filter(matches)
  const notDeleted = deletedItems.notDeleted.filter(({ label }) =>
    matches(label),
  )
  const hasNoMatch =
    visiblePaths.length + keptPaths.length + notDeleted.length === 0

  const handleClose = (): void => {
    // Closing mid-restore would hide which skills came back.
    if (!isRestoring) dispatch(closeDeletedItems())
  }

  const handleUndo = (): void => {
    if (!canUndo || isRestoring) return
    setErrorMessage('')
    startRestore(async () => {
      const outcome = await undoDelete(deletedItems)
      if (outcome.isDone) dispatch(showDeletedItems(outcome.deletedItems))
      else setErrorMessage(`Could not restore: ${outcome.message}`)
      // The Undo button is gone or disabled now, so give focus a stable place.
      titleRef.current?.focus()
    })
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
          const target =
            opener instanceof HTMLElement &&
            opener.isConnected &&
            opener !== document.body
              ? opener
              : document.querySelector<HTMLElement>('#main-content')
          target?.focus()
        }}
      >
        <DialogHeader className="pr-8">
          <div className="flex items-center gap-2">
            {headline.tone === 'restored' ? (
              <CheckCircle
                className="h-5 w-5 shrink-0 text-success"
                aria-hidden
              />
            ) : (
              <Trash2
                className="h-5 w-5 shrink-0 text-destructive"
                aria-hidden
              />
            )}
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
          {normalizedQuery !== '' && (
            <span
              role="status"
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs tabular-nums text-muted-foreground"
            >
              {visiblePaths.length} of {totalCount}
            </span>
          )}
        </div>

        {hasNoMatch ? (
          <div className="flex min-h-35 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <p>No paths match “{query.trim()}”</p>
            <Button variant="ghost" size="sm" onClick={() => setQuery('')}>
              Clear
            </Button>
          </div>
        ) : (
          <>
            {visibleGroups.length > 0 && (
              <div
                data-testid="deleted-items-list"
                className="overflow-y-auto rounded-md border"
              >
                {visibleGroups.map(({ group, entries }) => (
                  <DeletedGroup
                    // Agents, skills and the orphan group never share a label.
                    key={group.tombstoneId ?? group.label}
                    deletedItems={deletedItems}
                    group={group}
                    entries={entries}
                  />
                ))}
              </div>
            )}
            {keptPaths.length + notDeleted.length > 0 && (
              <div className="max-h-[25vh] shrink-0 space-y-2 overflow-y-auto">
                {notDeleted.length > 0 && (
                  <OtherPaths title={`${notDeleted.length} not deleted`}>
                    {notDeleted.map(({ label, message }) => (
                      <li key={label}>
                        <PathText path={label} />
                        <p className="break-words text-destructive">
                          {message}
                        </p>
                      </li>
                    ))}
                  </OtherPaths>
                )}
                {keptPaths.length > 0 && (
                  <OtherPaths
                    icon={<Lock className="h-3 w-3" aria-hidden />}
                    title={`Kept ${keptPaths.length} protected ${pluralize(keptPaths.length, 'item')}`}
                  >
                    {keptPaths.map((path) => (
                      <li key={path}>
                        <PathText path={path} />
                      </li>
                    ))}
                  </OtherPaths>
                )}
              </div>
            )}
          </>
        )}

        <p
          role="alert"
          className="shrink-0 break-words text-sm text-destructive empty:hidden"
        >
          {errorMessage}
        </p>

        <div className="flex shrink-0 items-center gap-2">
          <CopyPathsButton
            paths={visiblePaths}
            onSettled={(copyError) => setErrorMessage(copyError)}
          />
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
                {isRestoring ? (
                  <Loader2 className="animate-spin motion-reduce:animate-none" />
                ) : (
                  <Undo2 />
                )}
                {isRestoring ? 'Restoring...' : 'Undo'}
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
        <header className="sticky top-0 z-10 border-b bg-card px-3 py-1.5 text-[13px]">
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
          {group.note && (
            <p className="break-all text-xs text-muted-foreground">
              {group.note}
            </p>
          )}
          {failure && (
            <p className="break-words text-xs text-destructive">{failure}</p>
          )}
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
      {isRestored ? (
        <Check className="mt-0.5 h-3.5 w-3.5 text-success" aria-hidden />
      ) : (
        <Minus className="mt-0.5 h-3.5 w-3.5 text-destructive" aria-hidden />
      )}
      <span className="min-w-0">
        <span className="sr-only">{isRestored ? 'Restored' : 'Deleted'} </span>
        <PathText path={entry.path} />
      </span>
      <span className={isRestored ? 'text-success' : 'text-muted-foreground'}>
        {isRestored ? 'Restored' : entry.kind}
      </span>
      {reason && (
        <p className="col-start-2 col-end-4 break-words text-foreground">
          {reason}
        </p>
      )}
    </li>
  )
}

/**
 * A full path whose last part stands out. It wraps after a slash and is never
 * cut, because the exact path is what the user opened the list for.
 * @param props - Absolute path, or a skill name when no path is known.
 * @returns Monospaced text.
 * @example <PathText path="/Users/me/.cursor/skills/task" />
 */
function PathText({ path }: { path: string }): React.ReactElement {
  const folders = path.split('/')
  const name = folders.pop()
  return (
    <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {folders.map((folder, depth) => (
        // Two folders of a path can share a name, but never a depth.
        // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- a path never reorders its folders.
        <Fragment key={depth}>
          {folder}/<wbr />
        </Fragment>
      ))}
      <span className="text-foreground">{name}</span>
    </span>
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

/**
 * Copies the listed paths, one per line. Reports a failure to the dialog,
 * because a toast would be behind it.
 * @param props - Paths the filter leaves, and where the dialog shows an error.
 * @returns The button, with a short "Copied" confirmation.
 */
function CopyPathsButton({
  paths,
  onSettled,
}: {
  paths: string[]
  /** Gets an empty string after a successful copy, which clears an old error. */
  onSettled: (errorMessage: string) => void
}): React.ReactElement {
  const [isCopied, setIsCopied] = useState(false)

  useCycleEffect(() => {
    if (!isCopied) return
    const timer = setTimeout(
      () => setIsCopied(false),
      COPIED_FEEDBACK_DURATION_MS,
    )
    return (): void => clearTimeout(timer)
  }, [isCopied])

  const handleCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(paths.join('\n'))
      onSettled('')
      setIsCopied(true)
    } catch {
      onSettled('Could not copy the paths')
    }
  }

  return (
    <Button
      variant="outline"
      onClick={handleCopy}
      disabled={paths.length === 0}
      className="tabular-nums"
    >
      {isCopied ? <Check /> : <Copy />}
      {isCopied
        ? 'Copied'
        : `Copy ${paths.length} ${pluralize(paths.length, 'path')}`}
    </Button>
  )
}
