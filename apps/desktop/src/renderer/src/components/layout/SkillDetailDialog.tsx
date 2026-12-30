import type React from 'react'
import { useState } from 'react'
import { match, P } from 'ts-pattern'

import { SkillDetail } from '@/renderer/src/components/skills/SkillDetail'
import { Dialog, DialogContent } from '@/renderer/src/components/ui/dialog'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  selectIsSkillDetailDialogOpen,
  selectSkill,
} from '@/renderer/src/redux/slices/skillsSlice'

/** Sonner's root; the Undo of a delete stays clickable above the dialog. */
const TOASTER_SELECTOR = '[data-sonner-toaster]'

/**
 * Puts the keyboard back where the skill was opened from. The dialog has no
 * trigger element, so Radix alone would leave the focus on the page body.
 */
function focusSkillList(event: Event): void {
  event.preventDefault()
  // The Tree keeps its row, so the arrow keys go on from there.
  const tree = document.querySelector<HTMLElement>('[role="tree"]')
  const target = tree ?? document.getElementById('main-content')
  target?.focus()
}

/**
 * Shows the selected skill while the Inspector is hidden, so a click on a card,
 * a Tree skill or a Tree file always opens its details, and the list behind it
 * does not move. {@link App} mounts it once.
 * @returns The dialog, closed while nothing is selected or the Inspector is open.
 * @example <SkillDetailDialog />
 */
export const SkillDetailDialog =
  function SkillDetailDialog(): React.ReactElement {
    const dispatch = useAppDispatch()
    const isOpen = useAppSelector(selectIsSkillDetailDialogOpen)
    const selectedSkill = useAppSelector((state) => state.skills.selectedSkill)
    // Closing clears the selection at once; the fade-out still needs the skill.
    const [shownSkill, setShownSkill] = useState(selectedSkill)
    if (selectedSkill !== null && selectedSkill !== shownSkill)
      setShownSkill(selectedSkill)

    return (
      <Dialog
        open={isOpen}
        onOpenChange={(open) => {
          // open is boolean.
          match(open)
            .with(false, () => {
              dispatch(selectSkill(null))
            })
            .with(true, () => undefined)
            .exhaustive()
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="flex h-[min(45rem,calc(100vh-4rem))] w-[calc(100vw-4rem)] max-w-240 flex-col gap-0 overflow-hidden p-0"
          onCloseAutoFocus={focusSkillList}
          onInteractOutside={(event) => {
            // A press on a toast is not a wish to leave the dialog.
            if (
              event.target instanceof Element &&
              event.target.closest(TOASTER_SELECTOR) !== null
            )
              event.preventDefault()
          }}
        >
          {
            // shownSkill is Skill | null.
            match(shownSkill)
              .with(null, () => null)
              .with(P.nonNullable, (shownSkill) => (
                <SkillDetail skill={shownSkill} isInDialog />
              ))
              .exhaustive()
          }
        </DialogContent>
      </Dialog>
    )
  }
