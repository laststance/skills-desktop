import { describe, expect, test, vi } from 'vitest'
import { render } from 'vitest-browser-react'

import '@/renderer/src/styles/globals.css'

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

  test('shows a compact 28px Clear button, the height of the List/Tree switch below it', async () => {
    // Arrange / Act
    const screen = await render(
      <FilterPill
        label="marked as orphaned"
        onClear={vi.fn()}
        testId="orphan-filter-pill"
      />,
    )

    // Assert
    const clear = screen.getByRole('button', { name: 'Clear' })
    await expect.element(clear).toBeVisible()
    expect(clear.element().getBoundingClientRect().height).toBe(28)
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

  test('keeps the agent name readable in the narrowest list pane', async () => {
    // Arrange / Act — 264px is the narrowest the panes get
    const screen = await render(
      <div style={{ width: 264 }}>
        <FilterPill
          label={
            <>
              for <strong>Claude Code</strong>
            </>
          }
          onClear={vi.fn()}
          testId="strip"
        />
      </div>,
    )

    // Assert — the whole name ends before Clear, and the sentence is still read out
    const strip = screen.getByTestId('strip')
    const name = strip.getByText('Claude Code', { exact: true }).element()
    const clear = strip.getByRole('button', { name: 'Clear' }).element()
    const label = name.parentElement
    expect(label?.scrollWidth).toBeLessThanOrEqual(label?.clientWidth ?? 0)
    expect(name.getBoundingClientRect().right).toBeLessThan(
      clear.getBoundingClientRect().left,
    )
    await expect
      .element(strip)
      .toMatchTextContent('Showing skills for Claude Code')
  })

  test('shows the whole sentence when the pane has room for it', async () => {
    // Arrange / Act
    const screen = await render(
      <div style={{ width: 464 }}>
        <FilterPill label="for Claude Code" onClear={vi.fn()} testId="strip" />
      </div>,
    )

    // Assert
    const prefix = screen.getByText('Showing skills', { exact: true }).element()
    expect(prefix.getBoundingClientRect().width).toBeGreaterThan(80)
  })
})
