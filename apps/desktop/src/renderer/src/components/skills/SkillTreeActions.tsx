import {
  Bookmark,
  MoreHorizontal,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import type { ReactElement } from 'react'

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
  const protectionLabel = protection ? getProtectionLabel(protection) : null
  const isProtected = protectionLabel !== null
  const bookmarked = useAppSelector((state) =>
    selectIsBookmarked(state, skill.name),
  )
  const busy = useAppSelector(selectIsBulkOpBusy)
  const visibility = getSkillItemVisibility(agentId, skill)
  const remove = (): void => {
    if (busy || isProtected || ambiguous) return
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
  }
  return (
    <div
      className="ml-auto flex shrink-0 items-center gap-0.5"
      onClick={(event) => event.stopPropagation()}
    >
      {protectionLabel !== null &&
        (protection?.state === 'needs-repair' ? (
          <ShieldAlert
            aria-label={protectionLabel}
            className="size-3 text-needs-review"
          />
        ) : (
          <ShieldCheck
            aria-label={protectionLabel}
            className="size-3 text-muted-foreground"
          />
        ))}
      {bookmarked && (
        <Bookmark aria-label="Bookmarked" className="size-3 text-primary" />
      )}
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
          {retry && (
            <DropdownMenuItem onSelect={retry}>
              Retry loading files
            </DropdownMenuItem>
          )}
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
          {canBookmarkSkill(skill) && (
            <DropdownMenuItem
              disabled={ambiguous}
              onSelect={() =>
                dispatch(
                  bookmarked
                    ? removeBookmark(skill.name)
                    : addBookmark({
                        name: skill.name,
                        ...skillToBookmarkData(skill),
                      }),
                )
              }
            >
              {bookmarked ? 'Remove bookmark' : 'Bookmark'}
            </DropdownMenuItem>
          )}
          {visibility.showCopyButton && (
            <DropdownMenuItem
              disabled={busy || ambiguous}
              onSelect={() => dispatch(setSkillToCopy(skill))}
            >
              Copy to…
            </DropdownMenuItem>
          )}
          {visibility.showAddButton && (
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
          )}
          {visibility.showUnlinkButton && (
            <DropdownMenuItem
              disabled={busy || isProtected || ambiguous}
              onSelect={() => {
                const symlink =
                  visibility.selectedAgentSymlink ??
                  visibility.selectedLocalSkillInfo
                if (symlink && !isProtected && !busy)
                  dispatch(setSkillToUnlink({ skill, symlink }))
              }}
            >
              Unlink…
            </DropdownMenuItem>
          )}
          {visibility.showDeleteButton && (
            <DropdownMenuItem
              disabled={busy || isProtected || ambiguous}
              onSelect={remove}
            >
              Delete…
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
