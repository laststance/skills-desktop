import type React from 'react'
import { useRef } from 'react'
import { describe, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from './tooltip'

/** A button with a tooltip, and a second one that returns the focus to it, as a closing dialog does. */
function TooltipPage(): React.ReactElement {
  const buttonRef = useRef<HTMLButtonElement>(null)
  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        {/* A wrapper, as around a button that can be disabled. */}
        <TooltipTrigger asChild>
          <span>
            <button ref={buttonRef} type="button">
              Copy to…
            </button>
          </span>
        </TooltipTrigger>
        <TooltipContent>Copy selected skills to agents</TooltipContent>
      </Tooltip>
      <button
        type="button"
        style={{ marginTop: 200 }}
        onClick={() => buttonRef.current?.focus()}
      >
        Close
      </button>
    </TooltipProvider>
  )
}

describe('TooltipTrigger', () => {
  test('shows the tooltip when the keyboard reaches the button', async () => {
    // Arrange
    const screen = await render(<TooltipPage />)

    // Act
    await userEvent.keyboard('{Tab}')

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Copy to…' }))
      .toHaveFocus()
    await expect
      .element(screen.getByRole('tooltip'))
      .toHaveTextContent('Copy selected skills to agents')
  })

  test('keeps the tooltip closed when a click returns the focus to the button', async () => {
    // Arrange
    const screen = await render(<TooltipPage />)

    // Act
    await screen.getByRole('button', { name: 'Close' }).click()

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Copy to…' }))
      .toHaveFocus()
    expect(screen.getByRole('tooltip').query()).toBeNull()
  })
})
