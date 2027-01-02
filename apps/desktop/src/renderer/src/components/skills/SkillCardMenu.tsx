import { Copy, Link2 } from 'lucide-react'
import type React from 'react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/src/components/ui/dropdown-menu'
import {
  focusMain,
  setMenuOpener,
} from '@/renderer/src/hooks/useDialogFocusReturn'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  selectIsBulkOpBusy,
  setSkillToCopy,
  setSkillToSymlink,
} from '@/renderer/src/redux/slices/skillsSlice'
import type { Skill } from '@/shared/types'

/** Where the menu of a card opens, and what gets the focus back. */
export interface CardMenuPlace {
  /** Distance from the inner left edge of the card, in px. */
  left: number
  /** Distance from the inner top edge of the card, in px. */
  top: number
  /** The control that had the focus, or null when the pointer opened the menu. */
  opener: HTMLElement | null
}

interface SkillCardMenuProps {
  skill: Skill
  canCopy: boolean
  canCreateSymlink: boolean
  isOpen: boolean
  place: CardMenuPlace
  onClose: () => void
}

/**
 * Work out where the menu of a card opens: at the pointer, or below the control that
 * has the focus.
 * @param card - The card the event was caught on.
 * @param event - Right-click, or the key that opens a menu.
 * @returns Place inside the card.
 * @example
 * getCardMenuPlace(event.currentTarget, event.nativeEvent) // => { left: 120, top: 40, opener: null }
 */
export function getCardMenuPlace(
  card: HTMLElement,
  event: MouseEvent | KeyboardEvent,
): CardMenuPlace {
  const box = card.getBoundingClientRect()
  const innerLeft = box.left + card.clientLeft
  const innerTop = box.top + card.clientTop
  if (event instanceof MouseEvent) {
    return {
      left: event.clientX - innerLeft,
      top: event.clientY - innerTop,
      opener: null,
    }
  }
  const opener = event.target instanceof HTMLElement ? event.target : card
  const openerBox = opener.getBoundingClientRect()
  return {
    left: openerBox.left - innerLeft,
    top: openerBox.bottom - innerTop,
    opener,
  }
}

/**
 * The right-click menu of a skill card: `Copy…` and `Create symlink…`.
 * {@link SkillItem} opens it and renders it only for a skill that one of them works
 * for. It hangs on an empty element, because the card takes no focus and is too wide
 * to open a menu beside.
 * @example
 * <SkillCardMenu skill={skill} canCopy canCreateSymlink isOpen={isMenuOpen} place={menuPlace} onClose={closeMenu} />
 */
export const SkillCardMenu = function SkillCardMenu({
  skill,
  canCopy,
  canCreateSymlink,
  isOpen,
  place,
  onClose,
}: SkillCardMenuProps): React.ReactElement {
  const dispatch = useAppDispatch()
  const isBulkOpBusy = useAppSelector(selectIsBulkOpBusy)

  return (
    <DropdownMenu
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute size-0"
          style={{ left: place.left, top: place.top }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        ref={(menu) => {
          if (menu && place.opener) setMenuOpener(menu, place.opener)
        }}
        align="start"
        sideOffset={2}
        aria-labelledby={undefined}
        aria-label={`Actions for ${skill.name}`}
        // The card is the React parent: without these an item would also open the
        // Inspector, and a right-click on the menu would open it again.
        onClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // A dialog that an item opened has the focus now, and gives it back later.
          if (document.activeElement !== document.body) return
          if (place.opener?.isConnected) {
            place.opener.focus({ preventScroll: true })
          } else focusMain()
        }}
      >
        {canCopy && (
          <DropdownMenuItem
            disabled={isBulkOpBusy}
            onSelect={() => dispatch(setSkillToCopy(skill))}
          >
            <Copy aria-hidden="true" />
            Copy…
          </DropdownMenuItem>
        )}
        {canCreateSymlink && (
          <DropdownMenuItem
            disabled={isBulkOpBusy}
            onSelect={() => dispatch(setSkillToSymlink(skill))}
          >
            <Link2 aria-hidden="true" />
            Create symlink…
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
