import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import type { SkillUpdateOutcome, SkillUpdateProgress } from '@/shared/types'

const mockCheckUpdates = vi.fn()
const mockApplyUpdates = vi.fn()
const mockCancel = vi.fn()
const mockGetSkills = vi.fn()
const mockGetAgents = vi.fn()
const mockGetSourceStats = vi.fn()
const mockScanStaleLockEntries = vi.fn()
let updateProgressListener:
  ((progress: SkillUpdateProgress) => void) | undefined

beforeEach(() => {
  vi.resetAllMocks()
  updateProgressListener = undefined
  mockGetSkills.mockResolvedValue([])
  mockGetAgents.mockResolvedValue([])
  mockGetSourceStats.mockResolvedValue({})
  mockScanStaleLockEntries.mockResolvedValue([])
  // Stub `electron` (not `window`) so the browser lane keeps its real DOM.
  vi.stubGlobal('electron', {
    skillsCli: {
      checkUpdates: mockCheckUpdates,
      applyUpdates: mockApplyUpdates,
      cancel: vi.fn(),
      cancelUpdate: mockCancel,
      onUpdateProgress: vi.fn(
        (callback: (progress: SkillUpdateProgress) => void) => {
          updateProgressListener = callback
          return (): void => {}
        },
      ),
    },
    skills: {
      getAll: mockGetSkills,
      scanStaleLockEntries: mockScanStaleLockEntries,
    },
    agents: { getAll: mockGetAgents },
    source: { getStats: mockGetSourceStats },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * Render the update control over a minimal store. The control's state is local;
 * Redux is present only because a successful update refreshes the app slices.
 * @returns Browser render handle.
 * @example await renderControl()
 */
async function renderControl() {
  const store = configureStore({
    reducer: {
      noop: (state: Record<string, never> = {}) => state,
    },
  })
  const { SkillUpdatesControl } = await import('./SkillUpdatesControl')
  return render(
    <Provider store={store}>
      <SkillUpdatesControl />
    </Provider>,
  )
}

/**
 * Build a terminal update outcome fixture.
 * @param overrides - Fields varied by the behavior under test.
 * @returns A complete structured update outcome.
 * @example makeOutcome({ results: [{ name: 'alpha', status: 'current' }] })
 */
function makeOutcome(
  overrides: Partial<SkillUpdateOutcome>,
): SkillUpdateOutcome {
  return {
    success: true,
    results: [],
    ...overrides,
  }
}

describe('SkillUpdatesControl', () => {
  test('checks updates without mutating skills and shows available update actions', async () => {
    // Arrange
    mockCheckUpdates.mockResolvedValue(
      makeOutcome({
        results: [
          { name: 'alpha-skill', status: 'update-available' },
          { name: 'beta-skill', status: 'current' },
        ],
      }),
    )
    const screen = await renderControl()

    // Act
    await screen.getByRole('button', { name: 'Check for updates' }).click()

    // Assert
    await expect.poll(() => mockCheckUpdates.mock.calls.length).toBe(1)
    expect(mockCheckUpdates).toHaveBeenCalledWith({
      operationId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      ),
    })
    expect(mockApplyUpdates).not.toHaveBeenCalled()
    await expect
      .element(screen.getByRole('dialog', { name: 'Skill updates' }))
      .toBeVisible()
    await expect.element(screen.getByText('alpha-skill')).toBeVisible()
    await expect
      .element(screen.getByText('Update available', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('beta-skill')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Update all (1)' }))
      .toBeVisible()
  })

  test('updates one available skill while preserving the other rows for follow-up', async () => {
    // Arrange
    mockCheckUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [
          { name: 'alpha-skill', status: 'update-available' },
          { name: 'beta-skill', status: 'update-available' },
        ],
      }),
    )
    mockApplyUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [{ name: 'alpha-skill', status: 'updated' }],
      }),
    )
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect.element(screen.getByText('alpha-skill')).toBeVisible()

    // Act
    await screen
      .getByRole('button', { name: 'Update alpha-skill', exact: true })
      .first()
      .click()

    // Assert
    await expect.poll(() => mockApplyUpdates.mock.calls.length).toBe(1)
    expect(mockApplyUpdates).toHaveBeenLastCalledWith({
      skills: ['alpha-skill'],
      operationId: expect.any(String),
    })
    await expect
      .element(screen.getByRole('dialog', { name: 'Skill updates' }))
      .toBeVisible()
    await expect
      .element(screen.getByText('Updated', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Update beta-skill' }))
      .toBeVisible()
    await expect.poll(() => mockGetSkills.mock.calls.length).toBe(1)
    await expect.poll(() => mockGetAgents.mock.calls.length).toBe(1)
    // The retry nudge must stay silent: every row the user selected came back
    // clean, and the attention beta still owes is not a failed update.
    expect(screen.getByText('Some skills were not updated').query()).toBeNull()
  })

  test('updates every available skill from the footer action', async () => {
    // Arrange
    mockCheckUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [
          { name: 'alpha-skill', status: 'update-available' },
          { name: 'beta-skill', status: 'update-available' },
          { name: 'current-skill', status: 'current' },
        ],
      }),
    )
    mockApplyUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [
          { name: 'alpha-skill', status: 'updated' },
          { name: 'beta-skill', status: 'updated' },
        ],
      }),
    )
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect
      .element(screen.getByRole('button', { name: 'Update all (2)' }))
      .toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Update all (2)' }).click()

    // Assert
    await expect.poll(() => mockApplyUpdates.mock.calls.length).toBe(1)
    expect(mockApplyUpdates).toHaveBeenLastCalledWith({
      skills: ['alpha-skill', 'beta-skill'],
      operationId: expect.any(String),
    })
    await expect
      .poll(() =>
        document.querySelector('[data-testid="skill-updates-dialog"]'),
      )
      .toBeNull()
  })

  test('keeps the finished update open when it names an old copy that was not updated', async () => {
    // Arrange
    const oldCopyMessage =
      'This update does not change /Users/test/.cursor/skills/alpha-skill. An agent that reads it from there can still load the old version.'
    mockCheckUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [
          {
            name: 'alpha-skill',
            status: 'update-available',
            userMessage: oldCopyMessage,
          },
        ],
      }),
    )
    mockApplyUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [
          {
            name: 'alpha-skill',
            status: 'updated',
            userMessage: oldCopyMessage,
          },
        ],
      }),
    )
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()

    // Act
    await screen.getByRole('button', { name: 'Update all (1)' }).click()

    // Assert
    await expect
      .element(screen.getByText('Updated', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText(oldCopyMessage)).toBeVisible()
    await screen.getByRole('button', { name: 'Close' }).first().click()
    await expect
      .poll(() =>
        document.querySelector('[data-testid="skill-updates-dialog"]'),
      )
      .toBeNull()
  })

  test('keeps the dialog open with the backend failure when updating fails', async () => {
    // Arrange
    mockCheckUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [
          { name: 'alpha-skill', status: 'update-available' },
          { name: 'beta-skill', status: 'update-available' },
        ],
      }),
    )
    mockApplyUpdates.mockResolvedValueOnce(
      makeOutcome({
        success: false,
        userMessage: 'Skill update failed: network unavailable',
        results: [
          {
            name: 'alpha-skill',
            status: 'failed',
            userMessage: 'network unavailable',
          },
        ],
      }),
    )
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect.element(screen.getByText('alpha-skill')).toBeVisible()

    // Act
    await screen
      .getByRole('button', { name: 'Update alpha-skill', exact: true })
      .first()
      .click()

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: 'Skill updates' }))
      .toBeVisible()
    await expect
      .element(screen.getByText('Skill update failed: network unavailable'))
      .toBeVisible()
    await expect.element(screen.getByText('beta-skill')).toBeVisible()
    await expect.poll(() => mockGetSkills.mock.calls.length).toBe(1)
  })

  test('keeps rows unverified instead of claiming removal when the mutation run itself fails', async () => {
    // Arrange — a corrupt/unreadable lock can fail before main classifies any row.
    mockCheckUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [{ name: 'alpha-skill', status: 'update-available' }],
      }),
    )
    mockApplyUpdates.mockResolvedValueOnce(
      makeOutcome({
        success: false,
        userMessage: 'Skill update failed: lock file is unreadable',
        results: [],
      }),
    )
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect.element(screen.getByText('alpha-skill')).toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Update alpha-skill' }).click()

    // Assert — the existing row remains available/unverified rather than becoming
    // a false “no longer installed” skipped row.
    await expect
      .element(screen.getByText('Skill update failed: lock file is unreadable'))
      .toBeVisible()
    await expect.element(screen.getByText('alpha-skill')).toBeVisible()
    await expect
      .element(screen.getByText('Update available', { exact: true }))
      .toBeVisible()
    expect(screen.getByText('no longer installed').query()).toBeNull()
  })

  test('keeps the dialog open when a selected skill disappears before mutation', async () => {
    // Arrange
    mockCheckUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [{ name: 'alpha-skill', status: 'update-available' }],
      }),
    )
    mockApplyUpdates.mockResolvedValueOnce(makeOutcome({ results: [] }))
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect
      .element(screen.getByRole('button', { name: 'Update alpha-skill' }))
      .toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Update alpha-skill' }).click()

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: 'Skill updates' }))
      .toBeVisible()
    await expect
      .element(
        screen.getByText(
          'Some selected skills are no longer installed. Run the check again before retrying.',
        ),
      )
      .toBeVisible()
    await expect.poll(() => mockGetSkills.mock.calls.length).toBe(1)
    expect(
      screen.getByRole('button', { name: 'Update alpha-skill' }).query(),
    ).toBeNull()
    await expect
      .element(screen.getByText('Skipped', { exact: true }))
      .toBeVisible()
  })

  test('keeps partial mutation results visible when one skill is skipped for safety', async () => {
    // Arrange
    mockCheckUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [
          { name: 'alpha-skill', status: 'update-available' },
          { name: 'beta-skill', status: 'update-available' },
        ],
      }),
    )
    mockApplyUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [
          { name: 'alpha-skill', status: 'updated' },
          {
            name: 'beta-skill',
            status: 'skipped',
            userMessage: 'real directory in an agent slot',
          },
        ],
      }),
    )
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect
      .element(screen.getByRole('button', { name: 'Update all (2)' }))
      .toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Update all (2)' }).click()

    // Assert — success at the operation level is not proof every row applied;
    // the user must still see the skipped row instead of a premature close.
    await expect
      .element(screen.getByRole('dialog', { name: 'Skill updates' }))
      .toBeVisible()
    await expect
      .element(screen.getByText('Updated', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('Skipped', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('real directory in an agent slot'))
      .toBeVisible()
    await expect.poll(() => mockGetSkills.mock.calls.length).toBe(1)
    expect(
      screen.getByRole('button', { name: /Update all/ }).query(),
    ).toBeNull()
  })

  test('ignores progress emitted by another update operation', async () => {
    // Arrange — keep the check in flight so foreign and owned progress can race it.
    mockCheckUpdates.mockReturnValue(new Promise(() => {}))
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect
      .element(screen.getByText('Checking for updates…'))
      .toBeVisible()
    const operationId = mockCheckUpdates.mock.calls[0]?.[0]
      .operationId as string

    // Act — emit this check's event first, then a foreign operation's event.
    // If operation filtering regresses to "last event wins", the foreign text
    // replaces the owned text and this test fails.
    updateProgressListener?.({
      phase: 'checking',
      message: 'Checking alpha upstream',
      operationId,
    })
    updateProgressListener?.({
      phase: 'checking',
      message: 'Foreign update progress',
      operationId: 'foreign-operation',
    })

    // Assert
    await expect
      .element(screen.getByText('Checking alpha upstream'))
      .toBeVisible()
    expect(screen.getByText('Foreign update progress').query()).toBeNull()
  })

  test('offers retry after a failed update check', async () => {
    // Arrange
    mockCheckUpdates
      .mockRejectedValueOnce(new Error('lock file is unreadable'))
      .mockResolvedValueOnce(makeOutcome({ results: [] }))
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect
      .element(screen.getByText('lock file is unreadable'))
      .toBeVisible()
    expect(
      screen
        .getByText('Install skills globally before checking for updates.')
        .query(),
    ).toBeNull()

    // Act
    await screen.getByRole('button', { name: 'Retry check' }).click()

    // Assert
    await expect.poll(() => mockCheckUpdates.mock.calls.length).toBe(2)
    await expect
      .element(
        screen.getByText(
          'Install skills globally before checking for updates.',
        ),
      )
      .toBeVisible()
    expect(screen.getByText('lock file is unreadable').query()).toBeNull()
  })

  test('shows the empty state when no installed skills are updateable', async () => {
    // Arrange
    mockCheckUpdates.mockResolvedValue(makeOutcome({ results: [] }))
    const screen = await renderControl()

    // Act
    await screen.getByRole('button', { name: 'Check for updates' }).click()

    // Assert
    await expect
      .element(
        screen.getByText(
          'Install skills globally before checking for updates.',
        ),
      )
      .toBeVisible()
    expect(
      screen.getByRole('button', { name: /Update all/ }).query(),
    ).toBeNull()
  })

  test('ignores the terminal outcome of a cancelled check after reopening', async () => {
    // Arrange — the first check resolves only after the user cancels and starts again.
    let finishFirstCheck: ((outcome: SkillUpdateOutcome) => void) | undefined
    mockCheckUpdates
      .mockImplementationOnce(
        async () =>
          new Promise<SkillUpdateOutcome>((resolve) => {
            finishFirstCheck = resolve
          }),
      )
      .mockResolvedValueOnce(
        makeOutcome({
          results: [{ name: 'beta-skill', status: 'current' }],
        }),
      )
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await screen.getByRole('button', { name: 'Cancel check' }).click()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect.element(screen.getByText('beta-skill')).toBeVisible()

    // Act — the stale first invocation finally acknowledges its cancellation.
    finishFirstCheck?.(
      makeOutcome({
        results: [{ name: 'alpha-skill', status: 'update-available' }],
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    // Assert
    expect(screen.getByText('alpha-skill').query()).toBeNull()
    await expect.element(screen.getByText('beta-skill')).toBeVisible()
  })

  test('shows the IPC failure message when the mutation call itself rejects', async () => {
    // Arrange — a transport-level rejection never becomes a structured outcome;
    // the dialog must still surface the reason instead of hanging in "updating".
    mockCheckUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [{ name: 'alpha-skill', status: 'update-available' }],
      }),
    )
    mockApplyUpdates.mockRejectedValueOnce(
      new Error('update IPC channel closed'),
    )
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect.element(screen.getByText('alpha-skill')).toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Update alpha-skill' }).click()

    // Assert
    await expect
      .element(screen.getByText('update IPC channel closed'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('dialog', { name: 'Skill updates' }))
      .toBeVisible()
  })

  test('keeps mutation rows the check never saw instead of dropping them', async () => {
    // Arrange — the backend can report rows beyond the checked selection (for
    // example a dependency pulled into the same transaction); merging must not
    // silently lose them.
    mockCheckUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [{ name: 'alpha-skill', status: 'update-available' }],
      }),
    )
    mockApplyUpdates.mockResolvedValueOnce(
      makeOutcome({
        results: [
          { name: 'alpha-skill', status: 'updated' },
          { name: 'gamma-skill', status: 'update-available' },
        ],
      }),
    )
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect.element(screen.getByText('alpha-skill')).toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Update alpha-skill' }).click()

    // Assert — gamma still needs attention, so the dialog stays open with its
    // row visible even though the original check never listed it.
    await expect.element(screen.getByText('gamma-skill')).toBeVisible()
  })

  test('closes the dialog when the user dismisses it with Escape', async () => {
    // Arrange
    mockCheckUpdates.mockResolvedValue(makeOutcome({ results: [] }))
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect
      .element(screen.getByRole('dialog', { name: 'Skill updates' }))
      .toBeVisible()

    // Act — the dialog's own onOpenChange path (Escape/outside interaction)
    // must run the same close logic as the Close button.
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect
      .poll(() =>
        document.querySelector('[data-testid="skill-updates-dialog"]'),
      )
      .toBeNull()
  })

  test('restores focus to the Check for updates button when the dialog closes', async () => {
    // Arrange
    mockCheckUpdates.mockResolvedValue(makeOutcome({ results: [] }))
    const screen = await renderControl()
    const trigger = screen.getByRole('button', { name: 'Check for updates' })
    await trigger.click()
    await expect
      .element(screen.getByRole('button', { name: 'Close' }).first())
      .toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Close' }).first().click()

    // Assert
    await expect
      .poll(() => document.activeElement)
      .toBe(trigger.query() as HTMLElement)
  })

  test('cancels an in-flight check through the backend cancellation channel', async () => {
    // Arrange — never settle the check; the test exercises only the cancel path.
    mockCheckUpdates.mockReturnValue(new Promise(() => {}))
    const screen = await renderControl()
    await screen.getByRole('button', { name: 'Check for updates' }).click()
    await expect
      .element(screen.getByRole('button', { name: 'Cancel check' }))
      .toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Cancel check' }).click()

    // Assert
    expect(mockCancel).toHaveBeenCalledTimes(1)
    expect(mockCancel).toHaveBeenCalledWith(
      mockCheckUpdates.mock.calls[0]?.[0].operationId,
    )
    await expect
      .poll(() =>
        document.querySelector('[data-testid="skill-updates-dialog"]'),
      )
      .toBeNull()
  })
})
