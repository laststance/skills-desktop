import { LayoutGrid, Pencil, PencilOff, Plus, RotateCcw } from 'lucide-react'
import type React from 'react'
import { useRef, useState } from 'react'
import { match } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  addPage,
  resetToDefaults,
  selectIsEditMode,
  toggleEditMode,
} from '@/renderer/src/redux/slices/dashboardSlice'
import { closeSymlinkCleanupDialog } from '@/renderer/src/redux/slices/uiSlice'

import { WidgetPicker } from './WidgetPicker'

/**
 * Edit-mode toggle bar.
 *
 * View mode: shows just the Edit toggle — keeps the default dashboard chrome
 * minimal.
 *
 * Edit mode: reveals three customization affordances side-by-side with the
 * Done button:
 *   - "+ Widget" opens WidgetPicker (the reducer auto-overflows to a new
 *      page when the current one is full).
 *   - "+ Page" appends a blank page and switches to it.
 *   - "Reset" asks for confirmation, then restores the default preset.
 *
 * Gating the destructive affordances behind the edit toggle mirrors how
 * native macOS apps hide customization until the user opts in — clean
 * default, full control once requested.
 */
export const DashboardEditToolbar =
  function DashboardEditToolbar(): React.ReactElement {
    const dispatch = useAppDispatch()
    const isEditMode = useAppSelector(selectIsEditMode)
    const [isPickerOpen, setIsPickerOpen] = useState(false)
    const widgetButtonRef = useRef<HTMLButtonElement>(null)
    const editToggleRef = useRef<HTMLButtonElement>(null)

    const handleOpenPicker = (): void => {
      setIsPickerOpen(true)
    }

    const handlePickerOpenChange = (open: boolean): void => {
      setIsPickerOpen(open)
    }

    // The picker has no DialogTrigger, so Radix would leave the focus on <body>.
    const handlePickerCloseAutoFocus = (event: Event): void => {
      event.preventDefault()
      // ⌘E still works while the picker is open, and removes the Widget button.
      const target = widgetButtonRef.current ?? editToggleRef.current
      target?.focus()
    }

    const handleAddPage = (): void => {
      dispatch(addPage())
    }

    const handleResetLayout = (): void => {
      // Destructive: user's custom arrangement is replaced by the preset.
      // Confirm before throwing away work — `window.confirm` is adequate here
      // since this is a rare, deliberate action.
      const userConfirmed = window.confirm(
        'Reset dashboard to default layout? Your current arrangement will be lost.',
      )
      // userConfirmed is boolean.
      match(userConfirmed)
        .with(true, () => {
          dispatch(closeSymlinkCleanupDialog())
          dispatch(resetToDefaults())
        })
        .with(false, () => undefined)
        .exhaustive()
    }

    const handleToggleEditMode = (): void => {
      dispatch(closeSymlinkCleanupDialog())
      dispatch(toggleEditMode())
    }

    return (
      <>
        {/* Wraps because the four edit buttons are wider than the 264px panel floor. */}
        <div className="flex flex-wrap items-center justify-end gap-1 px-3 py-1 border-b border-border shrink-0">
          {
            // isEditMode is boolean.
            match(isEditMode)
              .with(true, () => (
                <>
                  <Button
                    ref={widgetButtonRef}
                    variant="ghost"
                    size="sm"
                    onClick={handleOpenPicker}
                    className="gap-1.5 text-xs"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Widget
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleAddPage}
                    className="gap-1.5 text-xs"
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                    Page
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleResetLayout}
                    className="gap-1.5 text-xs text-muted-foreground"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset
                  </Button>
                </>
              ))
              .with(false, () => null)
              .exhaustive()
          }
          <Button
            ref={editToggleRef}
            // isEditMode is boolean.
            variant={match(isEditMode)
              .returnType<
                | 'default'
                | 'link'
                | 'destructive'
                | 'outline'
                | 'secondary'
                | 'ghost'
                | null
                | undefined
              >()
              .with(true, () => 'secondary')
              .with(false, () => 'ghost')
              .exhaustive()}
            size="sm"
            onClick={handleToggleEditMode}
            aria-pressed={isEditMode}
            className="gap-1.5 text-xs"
          >
            {
              // isEditMode is boolean.
              match(isEditMode)
                .with(true, () => (
                  <>
                    <PencilOff className="h-3.5 w-3.5" />
                    Done
                  </>
                ))
                .with(false, () => (
                  <>
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </>
                ))
                .exhaustive()
            }
          </Button>
        </div>
        <WidgetPicker
          open={isPickerOpen}
          onOpenChange={handlePickerOpenChange}
          onCloseAutoFocus={handlePickerCloseAutoFocus}
        />
      </>
    )
  }
