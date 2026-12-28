import { describe, expect, test, vi } from 'vitest'
import { render } from 'vitest-browser-react'

import { FilterPill } from './FilterPill'

/**
 * FilterPill is presentational — it does not subscribe to Redux. The contract
 * worth pinning is: it renders the label after the static "Showing skills "
 * prefix, exposes the `data-testid` so MainContent can locate it, and calls
 * `onClear` when the Clear button is clicked. MainContent's pill-stacking
 * tests exercise the integration; this file stays focused on the primitive.
 */
describe('FilterPill', () => {
  test('shows "Showing skills <label>" and clears the filter when Clear is clicked', async () => {
    // Arrange
    const onClear = vi.fn()
    const screen = await render(
      <FilterPill
        label={
          <>
            for <strong>Claude Code</strong>
          </>
        }
        onClear={onClear}
        testId="agent-filter-pill"
      />,
    )
    const pill = screen.getByTestId('agent-filter-pill')

    // Assert
    await expect.element(pill).toBeInTheDocument()
    await expect
      .element(pill)
      .toMatchTextContent('Showing skills for Claude Code')

    // Act
    await pill.getByRole('button', { name: /Clear/i }).click()

    // Assert
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  test('gives the full sentence as a tooltip and keeps the count beside the label', async () => {
    // Arrange / Act
    const screen = await render(
      <FilterPill
        label="except a/one"
        count="61 hidden"
        title="Showing skills except a/one · 61 hidden"
        onClear={vi.fn()}
        testId="strip"
      />,
    )

    // Assert
    const strip = screen.getByTestId('strip')
    await expect
      .element(strip)
      .toMatchTextContent('Showing skills except a/one · 61 hidden')
    await expect
      .element(screen.getByTitle('Showing skills except a/one · 61 hidden'))
      .toBeInTheDocument()
  })
})
