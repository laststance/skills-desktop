import type React from 'react'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/renderer/src/components/ui/dropdown-menu'

import { useDialogFocusReturn } from './useDialogFocusReturn'

/** A dialog that opens from state, without a `DialogTrigger`. */
function StateDialog({
  title,
  open,
  onClose,
  children,
}: {
  title: string
  open: boolean
  onClose: () => void
  children?: React.ReactNode
}): React.ReactElement {
  const focusReturn = useDialogFocusReturn()
  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent {...focusReturn}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>Test</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  )
}

/** The list area with a button that opens a dialog. */
function ListWithButton({
  disabledAfterClick = false,
}: {
  disabledAfterClick?: boolean
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const [isDisabled, setIsDisabled] = useState(false)
  const [isRemoved, setIsRemoved] = useState(false)
  return (
    <main id="main-content" tabIndex={-1}>
      {!isRemoved && (
        <button
          type="button"
          disabled={isDisabled}
          onClick={() => setOpen(true)}
        >
          Add
        </button>
      )}
      <button type="button">Other</button>
      <button type="button" onClick={() => setIsRemoved(true)}>
        Finish the rescan
      </button>
      <StateDialog title="Add" open={open} onClose={() => setOpen(false)}>
        {disabledAfterClick && (
          <button type="button" onClick={() => setIsDisabled(true)}>
            Add to all agents
          </button>
        )}
      </StateDialog>
    </main>
  )
}

/** Finish the rescan that removes the opener, without moving the focus. */
function finishRescan(): void {
  ;[...document.querySelectorAll('button')]
    .find((button) => button.textContent === 'Finish the rescan')
    ?.click()
}

describe('useDialogFocusReturn', () => {
  test('goes to the list area when the action disabled the button that opened the dialog', async () => {
    // Arrange
    const screen = await render(<ListWithButton disabledAfterClick />)
    await screen.getByRole('button', { name: 'Add', exact: true }).click()
    await screen.getByRole('button', { name: 'Add to all agents' }).click()

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect.element(screen.getByRole('main')).toHaveFocus()
  })

  test('goes to the list area when the rescan after an action removes the button', async () => {
    // Arrange
    const screen = await render(<ListWithButton />)
    const button = screen.getByRole('button', { name: 'Add' })
    await button.click()
    await userEvent.keyboard('{Escape}')
    await expect.element(button).toHaveFocus()

    // Act
    finishRescan()

    // Assert
    await expect.element(screen.getByRole('main')).toHaveFocus()
  })

  test('leaves the focus alone when the user moved on before the rescan', async () => {
    // Arrange
    const screen = await render(<ListWithButton />)
    const button = screen.getByRole('button', { name: 'Add' })
    await button.click()
    await userEvent.keyboard('{Escape}')
    await expect.element(button).toHaveFocus()
    await userEvent.keyboard('{Tab}')

    // Act
    finishRescan()
    await expect.poll(() => button.query()).toBeNull()

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Other' }))
      .toHaveFocus()
  })

  test('returns to the button of the menu when a menu item opened the dialog', async () => {
    // Arrange
    function MenuPage(): React.ReactElement {
      const [open, setOpen] = useState(false)
      return (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger>Actions for Cursor</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => setOpen(true)}>
                Cleanup
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <StateDialog
            title="Cleanup"
            open={open}
            onClose={() => setOpen(false)}
          />
        </>
      )
    }
    const screen = await render(<MenuPage />)
    const button = screen.getByRole('button', { name: 'Actions for Cursor' })
    await button.click()
    await screen.getByRole('menuitem', { name: 'Cleanup' }).click()
    await expect.element(screen.getByRole('dialog')).toBeVisible()

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect.element(button).toHaveFocus()
  })

  test('returns to the Tree when a button of a row opened the dialog, so the arrow keys go on', async () => {
    // Arrange
    function TreePage(): React.ReactElement {
      const [open, setOpen] = useState(false)
      return (
        <>
          <div role="tree" tabIndex={0} aria-label="Installed skills">
            <div role="treeitem" aria-selected="true">
              <button type="button" tabIndex={-1} onClick={() => setOpen(true)}>
                Actions for alpha
              </button>
            </div>
          </div>
          <StateDialog
            title="Copy"
            open={open}
            onClose={() => setOpen(false)}
          />
        </>
      )
    }
    const screen = await render(<TreePage />)
    await screen.getByRole('button', { name: 'Actions for alpha' }).click()
    await expect.element(screen.getByRole('dialog')).toBeVisible()

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect.element(screen.getByRole('tree')).toHaveFocus()
  })

  test('returns to a button inside another dialog that is still open', async () => {
    // Arrange
    function NestedPage(): React.ReactElement {
      const [open, setOpen] = useState(false)
      return (
        <StateDialog title="Skill details" open onClose={() => {}}>
          <button type="button" onClick={() => setOpen(true)}>
            Unlink
          </button>
          <StateDialog
            title="Unlink?"
            open={open}
            onClose={() => setOpen(false)}
          />
        </StateDialog>
      )
    }
    const screen = await render(<NestedPage />)
    await screen.getByRole('button', { name: 'Unlink' }).click()
    await expect
      .element(screen.getByRole('dialog', { name: 'Unlink?' }))
      .toBeVisible()

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Unlink' }))
      .toHaveFocus()
  })
})
