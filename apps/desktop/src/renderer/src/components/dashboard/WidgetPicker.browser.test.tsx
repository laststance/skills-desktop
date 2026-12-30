import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { toDashboardPageName } from '@/renderer/src/components/dashboard/types'

import '@/renderer/src/styles/globals.css'

/**
 * Render the WidgetPicker open, inside a real-reducer store seeded with one
 * empty page so a clicked widget lands via the normal add path. dashboard /
 * skills / agents are the only slices the Skill Stats and Agent Coverage
 * previews read from — the preview mounts the REAL widget body.
 * @param onOpenChange - Spy for the dialog's open-state callback.
 * @returns Render handle + the Redux store for state assertions.
 */
async function renderPicker(onOpenChange: (open: boolean) => void) {
  const [
    { default: dashboardReducer, addPage },
    { default: skillsReducer },
    { default: agentsReducer },
    { default: widgetPickerReducer },
    { WidgetPicker },
  ] = await Promise.all([
    import('@/renderer/src/redux/slices/dashboardSlice'),
    import('@/renderer/src/redux/slices/skillsSlice'),
    import('@/renderer/src/redux/slices/agentsSlice'),
    import('@/renderer/src/redux/slices/widgetPickerSlice'),
    import('./WidgetPicker'),
  ])

  const store = configureStore({
    reducer: {
      dashboard: dashboardReducer,
      skills: skillsReducer,
      agents: agentsReducer,
      widgetPicker: widgetPickerReducer,
    },
  })
  // One empty page so the clicked widget is placed via the common add path.
  store.dispatch(addPage({ name: toDashboardPageName('Test Page') }))

  const screen = await render(
    <Provider store={store}>
      <WidgetPicker open={true} onOpenChange={onOpenChange} />
    </Provider>,
  )
  return { screen, store }
}

describe('WidgetPicker', () => {
  test('previews the first widget live when the modal opens', async () => {
    // Arrange + Act
    const { screen } = await renderPicker(vi.fn())

    // Assert: the focused row and the preview stage agree on Skill Stats.
    await expect
      .element(screen.getByRole('button', { name: /skill stats/i }))
      .toHaveFocus()
    await expect
      .element(screen.getByTestId('widget-picker-preview-body'))
      .toHaveAttribute('data-preview-type', 'stats')
  })

  test('swaps the preview to the live component of the hovered widget', async () => {
    // Arrange
    const { screen } = await renderPicker(vi.fn())

    // Act: hover Agent Coverage, because the preview already opens on Skill Stats.
    await screen.getByRole('button', { name: /agent coverage/i }).hover()

    // Assert: the Agent Coverage body now drives the preview.
    await expect
      .element(screen.getByTestId('widget-picker-preview-body'))
      .toHaveAttribute('data-preview-type', 'coverage')
  })

  test('adds the clicked widget to the page and closes the modal', async () => {
    // Arrange
    const onOpenChange = vi.fn()
    const { screen, store } = await renderPicker(onOpenChange)

    // Act: click the Skill Stats row (one-click-add).
    await screen.getByRole('button', { name: /skill stats/i }).click()

    // Assert: a stats widget was added to the page, and the modal was asked to
    // close.
    const pages = store.getState().dashboard.pages
    expect(pages[0]?.widgets).toHaveLength(1)
    expect(pages[0]?.widgets[0]?.type).toBe('stats')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test('updates the preview when a row receives keyboard focus', async () => {
    // Arrange
    const { screen } = await renderPicker(vi.fn())

    // Act: move keyboard focus onto the Agent Coverage row (no pointer involved).
    const coverageRow = screen
      .getByRole('button', { name: /agent coverage/i })
      .element()
    if (coverageRow instanceof HTMLElement) coverageRow.focus()

    // Assert: focus alone drives the live preview, so keyboard users get the
    // same preview as mouse users.
    await expect
      .element(screen.getByTestId('widget-picker-preview-body'))
      .toHaveAttribute('data-preview-type', 'coverage')
  })

  test('draws the whole focus ring of a row, which the list would cut off outside it', async () => {
    // Arrange
    const { screen } = await renderPicker(vi.fn())
    const firstRow = screen.getByRole('button', { name: /skill stats/i })
    await expect.element(firstRow).toHaveFocus()

    // Act: go to the Close button and back, so the focus comes from the keyboard.
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}{Tab}')

    // Assert: `inset` draws the 2px inside the row, so no edge can cut it.
    await expect.element(firstRow).toHaveFocus()
    expect(getComputedStyle(firstRow.element()).boxShadow).toMatch(
      /0px 0px 0px 2px inset/,
    )
  })
})
