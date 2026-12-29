import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render } from 'vitest-browser-react'

import type {
  IsoTimestamp,
  SkillName,
  ToastId,
  TombstoneId,
} from '@/shared/types'
import { toIsoTimestamp, toSkillName, tombstoneId } from '@/shared/types'

// `vi.hoisted` exposes the dismiss spy so the hoisted `vi.mock('sonner')`
// factory can reference it. UndoToast's only external dependency is
// `toast.dismiss`, which it calls after the Undo restore settles.
const { mockToastDismiss } = vi.hoisted(() => ({ mockToastDismiss: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { dismiss: mockToastDismiss },
}))

const TOAST_ID = 'bulk-delete-123' as ToastId
const TOMBSTONE_A = tombstoneId('1729180800000-task-a1b2c3d4')
const TOMBSTONE_B = tombstoneId('1729180800000-theme-e5f6a7b8')
const SUMMARY = 'Deleted 2 skills. 5 symlinks removed.'

/**
 * Build an absolute ISO timestamp `secondsFromNow` in the future so the
 * countdown starts at a known, controllable value.
 * @param secondsFromNow - Offset added to `Date.now()`.
 * @returns ISO string suitable for the `expiresAt` prop.
 * @example futureIso(30) // 30s undo window
 */
function futureIso(secondsFromNow: number): IsoTimestamp {
  return toIsoTimestamp(
    new Date(Date.now() + secondsFromNow * 1_000).toISOString(),
  )
}

interface RenderOptions {
  skillNames?: SkillName[]
  tombstoneIds?: TombstoneId[]
  expiresAt?: IsoTimestamp
  summary?: string
  onUndo?: (ids: TombstoneId[]) => Promise<void> | void
  onView?: () => void
}

async function renderUndoToast(options: RenderOptions = {}) {
  const onUndo = options.onUndo ?? vi.fn()
  const { UndoToast } = await import('./UndoToast')
  const screen = await render(
    <UndoToast
      skillNames={
        options.skillNames ?? [toSkillName('task'), toSkillName('theme')]
      }
      tombstoneIds={options.tombstoneIds ?? [TOMBSTONE_A, TOMBSTONE_B]}
      expiresAt={options.expiresAt ?? futureIso(30)}
      summary={options.summary ?? SUMMARY}
      onUndo={onUndo}
      onView={options.onView ?? vi.fn()}
      toastId={TOAST_ID}
    />,
  )
  return { screen, onUndo }
}

describe('UndoToast', () => {
  beforeEach(() => {
    mockToastDismiss.mockReset()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('shows the deletion summary so the user knows what was removed', async () => {
    // Arrange
    const { screen } = await renderUndoToast({ summary: SUMMARY })

    // Act
    // (no interaction — assert the static summary line)

    // Assert
    await expect.element(screen.getByText(SUMMARY)).toBeInTheDocument()
  })

  test('offers an Undo button labelled with the count of skills being restored', async () => {
    // Arrange
    const { screen } = await renderUndoToast({
      skillNames: [toSkillName('task'), toSkillName('theme')],
    })

    // Act
    const undoButton = screen.getByRole('button', {
      name: 'Undo delete of 2 skills',
    })

    // Assert
    await expect.element(undoButton).toBeEnabled()
  })

  test('renders the countdown in muted color while the window is not yet urgent', async () => {
    // Arrange
    const { screen } = await renderUndoToast({ expiresAt: futureIso(30) })

    // Act — locate by the stable label suffix, not an exact second, so a
    // sub-second clock drift between futureIso(30) and render (30→29) can't
    // miss the element; ~30s is comfortably outside the urgent window either way.
    const countdown = screen.getByLabelText(/seconds remaining$/)

    // Assert
    await expect.element(countdown).toHaveClass('text-muted-foreground')
  })

  test('promotes the countdown to foreground color in the final urgent seconds', async () => {
    // Arrange
    const { screen } = await renderUndoToast({ expiresAt: futureIso(3) })

    // Act — locate by the stable label suffix, not an exact second, so a
    // sub-second clock drift between futureIso(3) and render (3→2) can't miss
    // the element; ~3s stays inside the urgent window either way.
    const countdown = screen.getByLabelText(/seconds remaining$/)

    // Assert
    await expect.element(countdown).toHaveClass('text-foreground')
  })

  test('ticks the countdown down over time as the window closes', async () => {
    // Arrange
    const { screen } = await renderUndoToast({ expiresAt: futureIso(2) })

    // Act
    // The setInterval tick recomputes remaining time every 250ms; poll until
    // the displayed seconds drop, proving the interval callback runs.
    // (no explicit interaction — time passing is the trigger)

    // Assert
    await expect
      .poll(() => screen.getByLabelText('1 seconds remaining').query(), {
        timeout: 2_500,
      })
      .not.toBeNull()
  })

  test('swaps the button for a restoring spinner while the undo is in flight', async () => {
    // Arrange
    // A never-resolving onUndo keeps the component pinned in the restoring
    // state long enough to observe the spinner label.
    let resolveUndo: () => void = () => {}
    const pendingUndo = vi.fn(
      async () =>
        new Promise<void>((resolve) => {
          resolveUndo = resolve
        }),
    )
    const { screen } = await renderUndoToast({
      skillNames: [toSkillName('task'), toSkillName('theme')],
      onUndo: pendingUndo,
    })

    // Act
    await screen
      .getByRole('button', { name: 'Undo delete of 2 skills' })
      .click()

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Restoring 2 skills' }))
      .toBeDisabled()

    // Cleanup: let the pending promise settle so no dangling handle remains.
    resolveUndo()
  })

  test('opens the deleted items list without closing the toast, so Undo stays one step away', async () => {
    // Arrange
    const onView = vi.fn()
    const { screen } = await renderUndoToast({ onView })

    // Act
    await screen.getByRole('button', { name: 'View' }).click()

    // Assert
    expect(onView).toHaveBeenCalledOnce()
    expect(mockToastDismiss).not.toHaveBeenCalled()
    await expect
      .element(screen.getByRole('button', { name: /Undo/ }))
      .toBeVisible()
  })

  test('does not open the list while a restore is changing it', async () => {
    // Arrange
    const { screen } = await renderUndoToast({
      onUndo: async () => new Promise<void>(() => {}),
    })

    // Act
    await screen.getByRole('button', { name: /Undo/ }).click()

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'View' }))
      .toBeDisabled()
  })

  test('dismisses its own toast after the undo restore resolves', async () => {
    // Arrange
    const onUndo = vi.fn(async () => {})
    const { screen } = await renderUndoToast({ onUndo })

    // Act
    await screen
      .getByRole('button', { name: 'Undo delete of 2 skills' })
      .click()

    // Assert
    await expect.poll(() => onUndo.mock.calls.length).toBe(1)
    expect(onUndo).toHaveBeenCalledWith([TOMBSTONE_A, TOMBSTONE_B])
    await expect.poll(() => mockToastDismiss.mock.calls.length).toBe(1)
    expect(mockToastDismiss).toHaveBeenCalledWith(TOAST_ID)
  })

  test('uses singular grammar when exactly one skill is being restored', async () => {
    // Arrange
    const { screen } = await renderUndoToast({
      skillNames: [toSkillName('task')],
      tombstoneIds: [TOMBSTONE_A],
    })

    // Act
    const undoButton = screen.getByRole('button', {
      name: 'Undo delete of 1 skill',
    })

    // Assert
    await expect.element(undoButton).toBeEnabled()
  })

  test('hides the Undo affordance entirely for an informational unlink toast', async () => {
    // Arrange
    // Unlink produces no tombstones, so there is nothing to undo and the
    // button must not render at all (vs a dead disabled button).
    const { screen } = await renderUndoToast({
      tombstoneIds: [],
      summary: '5 symlinks removed.',
    })

    // Act
    // (no interaction — assert the absence of any undo control)

    // Assert
    await expect
      .element(screen.getByText('5 symlinks removed.'))
      .toBeInTheDocument()
    expect(screen.getByRole('button', { name: /undo/i }).query()).toBeNull()
  })

  test('disables Undo and refuses to restore once the window has already expired', async () => {
    // Arrange
    // An already-past expiry makes remainingMs 0, so canUndo is false: the
    // button renders disabled and no restore can be triggered.
    const onUndo = vi.fn(async () => {})
    const expiredAt = new Date(Date.now() - 1_000).toISOString()
    const { screen } = await renderUndoToast({
      expiresAt: toIsoTimestamp(expiredAt),
      onUndo,
    })
    const undoButton = screen.getByRole('button', {
      name: 'Undo delete of 2 skills',
    })

    // Act
    // A click on the disabled button is a no-op in the browser; this confirms
    // the expired window cannot be undone via the UI.
    const buttonElement = undoButton.element()
    buttonElement.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    )

    // Assert
    await expect.element(undoButton).toBeDisabled()
    expect(onUndo).not.toHaveBeenCalled()
    expect(mockToastDismiss).not.toHaveBeenCalled()
  })
})
