import { describe, expect, test, vi } from 'vitest'
import { render } from 'vitest-browser-react'

import { TooltipProvider } from '@/renderer/src/components/ui/tooltip'

import { CollapseAllButton } from './CollapseAllButton'

describe('CollapseAllButton', () => {
  test('closes the open skills with one click and keeps the focus', async () => {
    // Arrange
    const onCollapse = vi.fn()
    const screen = await render(
      <TooltipProvider>
        <CollapseAllButton hasOpenSkill onCollapse={onCollapse} />
      </TooltipProvider>,
    )
    const button = screen.getByRole('button', { name: 'Collapse all skills' })

    // Act
    await button.click()
    await screen.rerender(
      <TooltipProvider>
        <CollapseAllButton hasOpenSkill={false} onCollapse={onCollapse} />
      </TooltipProvider>,
    )

    // Assert
    expect(onCollapse).toHaveBeenCalledOnce()
    await expect.element(button).toHaveAttribute('aria-disabled', 'true')
    await expect.element(button).toHaveFocus()
  })

  test('does nothing on a click while no skill is open', async () => {
    // Arrange
    const onCollapse = vi.fn()
    const screen = await render(
      <TooltipProvider>
        <CollapseAllButton hasOpenSkill={false} onCollapse={onCollapse} />
      </TooltipProvider>,
    )
    const button = screen.getByRole('button', { name: 'Collapse all skills' })

    // Act: Playwright refuses to click a disabled control, a person does not.
    await button.click({ force: true })

    // Assert
    expect(onCollapse).not.toHaveBeenCalled()
    await expect.element(button).toHaveAttribute('aria-disabled', 'true')
  })
})
