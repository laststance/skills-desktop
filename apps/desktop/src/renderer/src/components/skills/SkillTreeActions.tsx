import {
  Bookmark,
  MoreHorizontal,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import type { ReactElement } from 'react'
import { match, P } from 'ts-pattern'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/src/components/ui/dropdown-menu'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  addBookmark,
  removeBookmark,
  selectBookmarkName,
  selectIsBookmarked,
} from '@/renderer/src/redux/slices/bookmarkSlice'
import {
  openProtectDialog,
  selectProtectionByName,
} from '@/renderer/src/redux/slices/protectionSlice'
import {
  selectIsBulkOpBusy,
  setSkillToAddSymlinks,
  setSkillToCopy,
  setSkillToUnlink,
} from '@/renderer/src/redux/slices/skillsSlice'
import { setBulkConfirm } from '@/renderer/src/redux/slices/uiSlice'
import type { Skill, SkillName } from '@/shared/types'

import { canBookmarkSkill, skillToBookmarkData } from './bookmarkHelpers'
import { getProtectionLabel } from './protectionCopy'
import { partitionGlobalDeleteTargets } from './reviewedDestructiveTargets'
import { getSkillItemVisibility } from './skillItemHelpers'

/** Root-only actions use the same eligibility and reviewed destructive targets as List cards.
 * Shift+F10 and the visible overflow button share this menu; descendants never instantiate it.
 * @example <SkillTreeActions skill={skill} open={open} onOpenChange={setOpen} retry={retry} />
 */
export function SkillTreeActions({
  skill,
  open,
  onOpenChange,
  retry,
  ambiguous,
}: {
  skill: Skill
  open: boolean
  onOpenChange: (open: boolean) => void
  retry: (() => void) | null
  ambiguous: boolean
}): ReactElement {
  const dispatch = useAppDispatch()
  const agentId = useAppSelector((state) => state.ui.selectedAgentId)
  const protection = useAppSelector((state) =>
    selectProtectionByName(state).get(skill.name),
  )
  // protection is SkillProtection | undefined.
  const protectionLabel = match(protection)
    .with(P.nonNullable, (protection) => getProtectionLabel(protection))
    .with(undefined, () => null)
    .exhaustive()
  const isProtected = protectionLabel !== null
  const bookmarkName = useAppSelector((state) =>
    selectBookmarkName(state, skill),
  )
  const bookmarked = useAppSelector((state) =>
    selectIsBookmarked(state, bookmarkName),
  )
  const busy = useAppSelector(selectIsBulkOpBusy)
  const visibility = getSkillItemVisibility(agentId, skill)
  const remove = (): void => {
    // busy is boolean, isProtected is boolean, ambiguous is boolean.
    return match([busy, isProtected, ambiguous])
      .with(
        [true, P._, P._],
        [false, true, P._],
        [false, false, true],
        () => undefined,
      )
      .with([false, false, false], () => {
        const targets = partitionGlobalDeleteTargets(
          [skill],
          [skill.name],
          new Set<SkillName>(),
        )
        dispatch(
          setBulkConfirm({
            kind: 'delete',
            origin: 'row',
            skillNames: [skill.name],
            agentId: null,
            agentName: null,
            sourceSummary: null,
            ...targets,
          }),
        )
      })
      .exhaustive()
  }
  return (
    <div
      className="ml-auto flex shrink-0 items-center gap-0.5"
      onClick={(event) => event.stopPropagation()}
    >
      {
        // protectionLabel is string | null.
        match(protectionLabel)
          .with(P.nonNullable, (protectionLabel) =>
            protection?.state === 'needs-repair' ? (
              <ShieldAlert
                aria-label={protectionLabel}
                className="size-3 text-needs-review"
              />
            ) : (
              <ShieldCheck
                aria-label={protectionLabel}
                className="size-3 text-muted-foreground"
              />
            ),
          )
          .with(null, () => null)
          .exhaustive()
      }
      {
        // bookmarked is boolean.
        match(bookmarked)
          .with(true, () => (
            <Bookmark aria-label="Bookmarked" className="size-3 text-primary" />
          ))
          .with(false, () => null)
          .exhaustive()
      }
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Actions for ${skill.name}`}
            className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <MoreHorizontal className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            document.querySelector<HTMLElement>('[role="tree"]')?.focus()
          }}
        >
          {
            // retry is (() => void) | null.
            match(retry)
              .with(P.nonNullable, (retry) => (
                <DropdownMenuItem onSelect={retry}>
                  Retry loading files
                </DropdownMenuItem>
              ))
              .with(null, () => null)
              .exhaustive()
          }
          {protection && (
            <DropdownMenuItem
              disabled={ambiguous}
              onSelect={() =>
                dispatch(openProtectDialog({ kind: 'skill', name: skill.name }))
              }
            >
              {protectionLabel ?? 'Protect'}…
            </DropdownMenuItem>
          )}
          {
            // canBookmarkSkill(skill) is boolean.
            match(canBookmarkSkill(skill))
              .with(true, () => (
                <DropdownMenuItem
                  disabled={ambiguous}
                  onSelect={() =>
                    dispatch(
                      // bookmarked is boolean.
                      match(bookmarked)
                        .with(true, () => removeBookmark(bookmarkName))
                        .with(false, () =>
                          addBookmark({
                            name: bookmarkName,
                            ...skillToBookmarkData(skill),
                          }),
                        )
                        .exhaustive(),
                    )
                  }
                >
                  {
                    // bookmarked is boolean.
                    match(bookmarked)
                      .with(true, () => 'Remove bookmark')
                      .with(false, () => 'Bookmark')
                      .exhaustive()
                  }
                </DropdownMenuItem>
              ))
              .with(false, () => null)
              .exhaustive()
          }
          {
            // visibility.showCopyButton is boolean.
            match(visibility.showCopyButton)
              .with(true, () => (
                <DropdownMenuItem
                  disabled={busy || ambiguous}
                  onSelect={() => dispatch(setSkillToCopy(skill))}
                >
                  Copy to…
                </DropdownMenuItem>
              ))
              .with(false, () => null)
              .exhaustive()
          }
          {
            // visibility.showAddButton is boolean.
            match(visibility.showAddButton)
              .with(true, () => (
                <DropdownMenuItem
                  disabled={busy || ambiguous}
                  onSelect={() =>
                    dispatch(
                      agentId
                        ? setSkillToCopy(skill)
                        : setSkillToAddSymlinks(skill),
                    )
                  }
                >
                  Add to agents…
                </DropdownMenuItem>
              ))
              .with(false, () => null)
              .exhaustive()
          }
          {
            // visibility.showUnlinkButton is boolean.
            match(visibility.showUnlinkButton)
              .with(true, () => (
                <DropdownMenuItem
                  disabled={busy || isProtected || ambiguous}
                  onSelect={() => {
                    const symlink =
                      visibility.selectedAgentSymlink ??
                      visibility.selectedLocalSkillInfo
                    // symlink is SymlinkInfo | null, isProtected is boolean, busy is boolean.
                    match([symlink, isProtected, busy])
                      .with([P.nonNullable, false, false], ([symlink]) => {
                        dispatch(setSkillToUnlink({ skill, symlink }))
                      })
                      .with(
                        [null, P._, P._],
                        [P.nonNullable, true, P._],
                        [P.nonNullable, false, true],
                        () => undefined,
                      )
                      .exhaustive()
                  }}
                >
                  Unlink…
                </DropdownMenuItem>
              ))
              .with(false, () => null)
              .exhaustive()
          }
          {
            // visibility.showDeleteButton is boolean.
            match(visibility.showDeleteButton)
              .with(true, () => (
                <DropdownMenuItem
                  disabled={busy || isProtected || ambiguous}
                  onSelect={remove}
                >
                  Delete…
                </DropdownMenuItem>
              ))
              .with(false, () => null)
              .exhaustive()
          }
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
