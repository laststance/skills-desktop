import { ShieldAlert, ShieldCheck, X, type LucideIcon } from 'lucide-react'
import type React from 'react'
import { match, P } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import { useOpenFolder } from '@/renderer/src/hooks/useOpenFolder'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  dismissUpgradeNotice,
  openProtectDialog,
  selectRecordsWithoutCard,
} from '@/renderer/src/redux/slices/protectionSlice'
import type {
  AdoptSavedProtectionItem,
  ProtectionStatus,
} from '@/shared/protection'

/**
 * Strips above the skill list for everything about Protect that has no card: a
 * missing skill, a skill without its `SKILL.md`, a damaged record, and once the
 * result of the upgrade. MainContent mounts it below the filter strips.
 * @returns Stacked strips, or null when there is nothing to say.
 * @example <ProtectionNotices />
 */
export const ProtectionNotices =
  function ProtectionNotices(): React.ReactElement | null {
    const dispatch = useAppDispatch()
    const { revealInFinder } = useOpenFolder()
    const records = useAppSelector(selectRecordsWithoutCard)
    const unreadableRecords = useAppSelector(
      (state) => state.protection.unreadableRecords,
    )
    const upgradeItems = useAppSelector(
      (state) => state.protection.upgradeItems,
    )
    if (records.length + unreadableRecords.length + upgradeItems.length === 0) {
      return null
    }

    return (
      // Many skills can go missing at once; the list below must stay usable.
      <section
        aria-label="Protect notices"
        className="max-h-[40vh] shrink-0 overflow-y-auto"
      >
        {
          // upgradeItems is AdoptSavedProtectionItem[].
          match(upgradeItems)
            .with([P._, ...P.array()], () => (
              <UpgradeNotice
                items={upgradeItems}
                onDismiss={() => dispatch(dismissUpgradeNotice())}
              />
            ))
            .with([], () => null)
            .exhaustive()
        }
        {records.map((record) => (
          <NoticeStrip
            key={record.id}
            icon={ShieldAlert}
            text={describeRecord(record)}
            actions={
              <>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Restore ${record.skillName}…`}
                  onClick={() =>
                    dispatch(
                      openProtectDialog({ kind: 'record', id: record.id }),
                    )
                  }
                >
                  Restore…
                </Button>
                {
                  // record.state is ProtectionState.
                  match(record.state)
                    .with('missing', () => (
                      <Button
                        variant="ghost"
                        size="sm"
                        // The dialog behind `Restore…` has it too, so a narrow
                        // pane can keep each strip to two lines.
                        className="@max-sm:hidden"
                        aria-label={`Unprotect ${record.skillName}`}
                        onClick={() =>
                          dispatch(
                            openProtectDialog({
                              kind: 'delete-backups',
                              id: record.id,
                            }),
                          )
                        }
                      >
                        Unprotect
                      </Button>
                    ))
                    .with('protected', 'needs-repair', () => null)
                    .exhaustive()
                }
              </>
            }
          />
        ))}
        {unreadableRecords.map(({ id, path }) => (
          <NoticeStrip
            key={id}
            icon={ShieldAlert}
            text={
              <>
                The backup record <strong className="font-medium">{id}</strong>{' '}
                is damaged.
              </>
            }
            actions={
              <>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Reveal ${id} in Finder`}
                  onClick={() => void revealInFinder(path)}
                >
                  Reveal in Finder
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Delete backups of ${id}`}
                  onClick={() =>
                    dispatch(openProtectDialog({ kind: 'delete-backups', id }))
                  }
                >
                  Delete backups
                </Button>
              </>
            }
          />
        ))}
      </section>
    )
  }

/** Say what happened to a protected folder that the list cannot show. */
function describeRecord({
  skillName,
  path,
  state,
}: ProtectionStatus): React.ReactNode {
  const name = <strong className="font-medium">{skillName}</strong>
  // state is ProtectionState.
  return match(state)
    .with('missing', () => <span title={path}>{name} is missing.</span>)
    .with('protected', 'needs-repair', () => (
      <span title={path}>
        {name} has no card: its SKILL.md is gone or cannot be read, or its
        folder is no longer in a skills folder.
      </span>
    ))
    .exhaustive()
}

interface NoticeStripProps {
  icon: LucideIcon
  text: React.ReactNode
  actions: React.ReactNode
}

/** One strip, in the shape of the filter strips above it. */
function NoticeStrip({
  icon: Icon,
  text,
  actions,
}: NoticeStripProps): React.ReactElement {
  return (
    <div className="@container border-b border-border bg-warning/10 px-4 py-2">
      <div className="flex items-center gap-3">
        <Icon
          className="h-4 w-4 shrink-0 text-needs-review"
          aria-hidden="true"
        />
        <p className="min-w-0 flex-1 text-sm break-words">{text}</p>
        <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
      </div>
    </div>
  )
}

/** Names of one outcome, with the sentence that explains it. */
interface UpgradeGroup {
  outcome: AdoptSavedProtectionItem['outcome']
  text: string
}

const UPGRADE_GROUPS: readonly UpgradeGroup[] = [
  {
    outcome: 'protected',
    text: 'Now protected on the disk too, with backups. To add, rename or remove a file in them, unprotect them first:',
  },
  {
    outcome: 'downloaded',
    text: 'No longer protected, because they can be downloaded again:',
  },
  { outcome: 'not-protectable', text: 'Could not be protected:' },
  { outcome: 'not-found', text: 'No longer installed:' },
  {
    outcome: 'waiting',
    text: 'Could not be read or copied this time, so the app tries again at the next launch:',
  },
]

/**
 * Tells once what the upgrade did with the skills that an older version called
 * protected, grouped by outcome.
 */
function UpgradeNotice({
  items,
  onDismiss,
}: {
  items: readonly AdoptSavedProtectionItem[]
  onDismiss: () => void
}): React.ReactElement {
  return (
    <div className="flex items-start gap-3 border-b border-border bg-primary/5 px-4 py-2.5">
      <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1 text-sm">
        <p className="font-medium">Protect now also works outside this app</p>
        {UPGRADE_GROUPS.map(({ outcome, text }) => {
          const names = items
            .filter((item) => item.outcome === outcome)
            .map(describeUpgradeItem)
          // names is string[].
          return match(names)
            .with([], () => null)
            .with([P._, ...P.array()], () => (
              <p key={outcome} className="text-muted-foreground">
                {text}{' '}
                <span className="font-medium text-foreground">
                  {names.join(', ')}
                </span>
              </p>
            ))
            .exhaustive()
        })}
      </div>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Close the notice about Protect"
        className="shrink-0"
        onClick={onDismiss}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}

/** Name of a skill, with its earlier name, and the reason when it could not be protected. */
function describeUpgradeItem(item: AdoptSavedProtectionItem): string {
  const name = item.currentName
    ? `${item.currentName} (was ${item.name})`
    : item.name
  // item.outcome is one of 5 values.
  return match(item)
    .with({ outcome: 'not-protectable' }, (item) => `${name} (${item.reason})`)
    .with(
      { outcome: 'protected' },
      { outcome: 'downloaded' },
      { outcome: 'not-found' },
      { outcome: 'waiting' },
      () => name,
    )
    .exhaustive()
}
