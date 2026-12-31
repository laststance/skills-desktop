import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { describe, expect, test } from 'vitest'
import { render } from 'vitest-browser-react'

import '@/renderer/src/styles/globals.css'
import type { Skill, SymlinkInfo } from '@/shared/types'
import { toAbsolutePath, toSkillName, toSymlinkCount } from '@/shared/types'

/**
 * Builds a SymlinkInfo fixture for HealthWidget display-state tests.
 * @param status - Symlink status counted by the widget.
 * @returns Minimal symlink slot.
 * @example
 * makeSymlink('broken').status // => 'broken'
 */
function makeSymlink(status: SymlinkInfo['status']): SymlinkInfo {
  return {
    agentId: 'cursor',
    agentName: 'Cursor',
    status,
    linkPath: toAbsolutePath('/Users/test/.cursor/skills/task'),
    targetPath: toAbsolutePath('/Users/test/.agents/skills/task'),
    isLocal: false,
  }
}

/**
 * Builds a Skill fixture whose symlink slots drive the widget totals.
 * @param symlinks - Slots counted by the HealthWidget.
 * @returns Skill fixture for the Redux store.
 * @example
 * makeSkill([makeSymlink('valid')]).symlinkCount // => 1
 */
function makeSkill(symlinks: SymlinkInfo[]): Skill {
  return {
    name: toSkillName('task'),
    description: 'Task skill',
    path: toAbsolutePath('/Users/test/.agents/skills/task'),
    symlinkCount: toSymlinkCount(
      symlinks.filter((symlink) => symlink.status === 'valid').length,
    ),
    symlinks,
    isSource: true,
    isOrphan: false,
  }
}

/**
 * Renders HealthWidget with real skills/skillLock/ui reducers so button clicks update Redux normally.
 * @param skills - Skill inventory to seed through the fetchSkills.fulfilled reducer.
 * @param staleLockNames - Stale skill-lock records to seed; empty means a clean lock.
 * @param scanStatus - `unavailable` seeds a scan that could not read the lock.
 * @param unprunable - Stale records the scan refused to offer for deletion.
 * @param widthPx - Width of the scrolling widget body, as `WidgetShell` gives it.
 * @returns Browser screen and store.
 * @example
 * const { screen } = await renderHealthWidget([makeSkill([makeSymlink('broken')])])
 */
async function renderHealthWidget(
  skills: Skill[],
  staleLockNames: string[] = [],
  scanStatus: 'ok' | 'unavailable' = 'ok',
  unprunable: { name: string; reason: 'name-collision' | 'agent-copy' }[] = [],
  widthPx = 240,
) {
  const [
    { default: skillsReducer, fetchSkills },
    { default: skillLockReducer, fetchStaleLockEntries },
    { default: uiReducer },
    { HealthWidget },
  ] = await Promise.all([
    import('@/renderer/src/redux/slices/skillsSlice'),
    import('@/renderer/src/redux/slices/skillLockSlice'),
    import('@/renderer/src/redux/slices/uiSlice'),
    import('./HealthWidget'),
  ])
  const store = configureStore({
    reducer: {
      skills: skillsReducer,
      skillLock: skillLockReducer,
      ui: uiReducer,
    },
  })
  store.dispatch(fetchSkills.fulfilled(skills, 'req-skills'))
  // `pending` first: the reducer only applies a scan result whose requestId is
  // the newest one it issued, so a bare `fulfilled` would be ignored.
  store.dispatch(fetchStaleLockEntries.pending('req-lock', undefined))
  store.dispatch(
    fetchStaleLockEntries.fulfilled(
      scanStatus === 'ok'
        ? {
            status: 'ok',
            names: staleLockNames.map(toSkillName),
            unprunable: unprunable.map((entry) => ({
              ...entry,
              name: toSkillName(entry.name),
            })),
          }
        : { status: 'unavailable' },
      'req-lock',
      undefined,
    ),
  )

  const screen = await render(
    <Provider store={store}>
      <div
        data-testid="widget-body"
        className="overflow-auto"
        style={{ width: widthPx, height: 160 }}
      >
        <HealthWidget />
      </div>
    </Provider>,
  )
  return { screen, store }
}

/**
 * Read the words of an action a sighted user sees, without the ones that are
 * for screen readers only.
 * @param action - Button to read.
 * @returns Visible words, joined by single spaces.
 * @example readVisibleWords(button) // => 'Scan'
 */
function readVisibleWords(action: Element): string {
  const words: string[] = []
  const walker = document.createTreeWalker(action, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // `sr-only` clips its element to a 1px box.
    if ((node.parentElement?.getBoundingClientRect().width ?? 0) > 1)
      words.push(node.textContent?.trim() ?? '')
  }
  return words.filter(Boolean).join(' ')
}

describe('HealthWidget', () => {
  // protects=the percentage speaks about links only; fails_when=a real folder of an agent, or a link that Restore needs, is in the numbers; no_claim=the list of the cleanup, its own test covers that
  test('counts neither a real skill folder nor a link that waits for a protected skill', async () => {
    // Arrange
    const skill = makeSkill([
      { ...makeSymlink('valid'), isLocal: true, targetPath: undefined },
      { ...makeSymlink('broken'), waitsForRestore: true },
      makeSymlink('broken'),
    ])

    // Act
    const { screen } = await renderHealthWidget([skill])

    // Assert
    await expect
      .element(
        screen.getByRole('img', { name: '0 valid, 1 broken, 0 manual review' }),
      )
      .toBeInTheDocument()
    await expect.element(screen.getByText('0%')).toBeVisible()
  })

  test('opens the Symlink Health cleanup dialog when broken links exist', async () => {
    // Arrange
    const skills = [makeSkill([makeSymlink('valid'), makeSymlink('broken')])]
    const { screen, store } = await renderHealthWidget(skills)

    // Act
    await screen.getByRole('button', { name: 'Scan issues' }).click()

    // Assert
    expect(store.getState().ui.symlinkCleanupDialogOpen).toBe(true)
  })

  // protects=Symlink Health never says 100% while the source folder has a dead link; fails_when=the link is not counted or cannot be cleaned from here; no_claim=the scan that finds it
  test('counts a dead link in the source folder and offers to clean it', async () => {
    // Arrange
    const skill: Skill = {
      ...makeSkill([makeSymlink('valid')]),
      brokenSourceLink: {
        linkPath: toAbsolutePath('/Users/test/.agents/skills/task'),
        targetPath: toAbsolutePath('/Users/test/dev/task'),
      },
    }

    // Act
    const { screen } = await renderHealthWidget([skill])

    // Assert
    await expect.element(screen.getByText('50%')).toBeVisible()
    await expect
      .element(screen.getByRole('img', { name: '1 valid, 1 broken' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Scan issues' }))
      .toBeVisible()
  })

  test('shows Healthy instead of Scan issues when no broken links exist', async () => {
    // Arrange
    const skills = [makeSkill([makeSymlink('valid')])]

    // Act
    const { screen } = await renderHealthWidget(skills)

    // Assert
    await expect.element(screen.getByText('Healthy')).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Scan issues' }).query(),
    ).toBeNull()
  })

  test('shows Manual review instead of Healthy when only inaccessible links need attention', async () => {
    // Arrange
    const skills = [makeSkill([makeSymlink('inaccessible')])]

    // Act
    const { screen } = await renderHealthWidget(skills)

    // Assert
    await expect.element(screen.getByText('Manual review')).toBeVisible()
    await expect
      .element(screen.getByText('manual', { exact: true }))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('img', {
          name: '0 valid, 0 broken, 1 manual review',
        }),
      )
      .toBeInTheDocument()
    expect(screen.getByText('Healthy').query()).toBeNull()
    expect(screen.getByText('broken').query()).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Scan issues' }).query(),
    ).toBeNull()
  })

  test('splits cleanup-ready and manual-review counts when both need attention', async () => {
    // Arrange
    const skills = [
      makeSkill([
        makeSymlink('valid'),
        makeSymlink('broken'),
        makeSymlink('inaccessible'),
      ]),
    ]

    // Act
    const { screen } = await renderHealthWidget(skills)

    // Assert
    await expect
      .element(screen.getByText('broken', { exact: true }))
      .toBeVisible()
    // Exact: the footer's "Manual review" label now also renders in this state,
    // and a substring match would resolve to both.
    await expect
      .element(screen.getByText('manual', { exact: true }))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('img', {
          name: '1 valid, 1 broken, 1 manual review',
        }),
      )
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: 'Scan issues' }))
      .toBeVisible()
  })

  test('still flags manual review when a stale lock record coexists with it', async () => {
    // Arrange — the case that hid the label: an unreadable link plus a lock
    // record. Neither CTA in the footer resolves an inaccessible link, so
    // dropping the label left that link with nothing pointing at it.
    const skills = [makeSkill([makeSymlink('inaccessible')])]

    // Act
    const { screen } = await renderHealthWidget(skills, ['old-skill'])

    // Assert
    await expect.element(screen.getByText('Manual review')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Prune lock' }))
      .toBeVisible()
  })

  test('still flags manual review when broken links coexist with it', async () => {
    // Arrange — same bug on the other flag: "Scan issues" opens the broken-link
    // cleanup, which never touches an inaccessible link.
    const skills = [
      makeSkill([makeSymlink('broken'), makeSymlink('inaccessible')]),
    ]

    // Act
    const { screen } = await renderHealthWidget(skills)

    // Assert
    await expect.element(screen.getByText('Manual review')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Scan issues' }))
      .toBeVisible()
  })

  test('does not present a remaining cleanup issue as 100 percent healthy', async () => {
    // Arrange
    const symlinks = [
      ...Array.from({ length: 1035 }, () => makeSymlink('valid')),
      makeSymlink('broken'),
    ]
    const skills = [makeSkill(symlinks)]

    // Act
    const { screen } = await renderHealthWidget(skills)

    // Assert
    await expect.element(screen.getByText('99.9%')).toBeVisible()
    expect(screen.getByText('100%').query()).toBeNull()
    await expect
      .element(screen.getByRole('button', { name: 'Scan issues' }))
      .toBeVisible()
  })
})

describe('HealthWidget stale skill-lock records', () => {
  test('offers Prune lock when the skills CLI still tracks a deleted skill', async () => {
    // Arrange
    const skills = [makeSkill([makeSymlink('valid')])]
    const { screen, store } = await renderHealthWidget(skills, ['old-skill'])

    // Act
    await screen.getByRole('button', { name: 'Prune lock' }).click()

    // Assert
    expect(store.getState().ui.lockPruneDialogOpen).toBe(true)
  })

  test('shows both actions at once when links are broken AND lock records are stale', async () => {
    // Arrange — the two problems are independent, so one must not hide the other.
    const skills = [makeSkill([makeSymlink('valid'), makeSymlink('broken')])]

    // Act
    const { screen } = await renderHealthWidget(skills, ['old-skill'])

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Scan issues' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Prune lock' }))
      .toBeVisible()
  })

  test('counts stale lock records separately from symlinks', async () => {
    // Arrange — a lock record has no agent and no link, so it cannot be folded
    // into the broken/inaccessible symlink tallies.
    const skills = [makeSkill([makeSymlink('valid')])]

    // Act
    const { screen } = await renderHealthWidget(skills, ['a', 'b'])

    // Assert
    await expect
      .element(screen.getByText('2 lock records to prune', { exact: true }))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('img', {
          name: '1 valid, 0 broken, 0 manual review',
        }),
      )
      .toBeInTheDocument()
  })

  test('does not report Healthy while lock records are still stale', async () => {
    // Arrange
    const skills = [makeSkill([makeSymlink('valid')])]

    // Act
    const { screen } = await renderHealthWidget(skills, ['old-skill'])

    // Assert
    expect(screen.getByText('Healthy').query()).toBeNull()
  })

  test('stays on Healthy when the lock scan came back unavailable', async () => {
    // Arrange — main could not compare the lock against disk. Offering a
    // cleanup action there would promise something main would refuse to do.
    const skills = [makeSkill([makeSymlink('valid')])]

    // Act
    const { screen } = await renderHealthWidget(skills, [], 'unavailable')

    // Assert
    await expect.element(screen.getByText('Healthy')).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Prune lock' }).query(),
    ).toBeNull()
  })

  test('counts blocked lock records so an all-blocked lock never reports Healthy', async () => {
    // Arrange
    // These records disagree with disk exactly as much as prunable ones do.
    // Leaving them out of the count showed "Healthy" while `skills -g update`
    // kept resurrecting the skills behind them.
    const skills = [makeSkill([makeSymlink('valid')])]

    // Act
    const { screen } = await renderHealthWidget(skills, [], 'ok', [
      { name: 'ambiguous', reason: 'name-collision' },
      { name: 'Ambiguous', reason: 'name-collision' },
    ])

    // Assert
    await expect
      .element(
        screen.getByText('2 lock records need attention', { exact: true }),
      )
      .toBeVisible()
    expect(screen.getByText('Healthy').query()).toBeNull()
  })

  test('offers Review lock rather than Prune lock when nothing can be removed', async () => {
    // Arrange
    // The dialog behind this button has no delete to offer, so promising a
    // prune would misdescribe what clicking it does.
    const skills = [makeSkill([makeSymlink('valid')])]

    // Act
    const { screen, store } = await renderHealthWidget(skills, [], 'ok', [
      { name: 'agent-owned', reason: 'agent-copy' },
    ])
    await screen.getByRole('button', { name: 'Review lock' }).click()

    // Assert
    expect(store.getState().ui.lockPruneDialogOpen).toBe(true)
  })

  test('still says Prune lock while at least one record can be removed', async () => {
    // Arrange
    // The discriminating case for the label: a mixed lock keeps the
    // destructive verb, because the button really does open a delete.
    const skills = [makeSkill([makeSymlink('valid')])]

    // Act
    const { screen } = await renderHealthWidget(skills, ['removable'], 'ok', [
      { name: 'agent-owned', reason: 'agent-copy' },
    ])

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Prune lock' }))
      .toBeVisible()
  })
})

describe('HealthWidget lock line', () => {
  test('says what each lock record needs, so 15 here does not contradict 2 in the banner', async () => {
    // Arrange
    const skills = [makeSkill([makeSymlink('valid')])]
    const blocked = Array.from({ length: 13 }, (_, index) => ({
      name: `agent-owned-${index}`,
      reason: 'agent-copy' as const,
    }))

    // Act
    const { screen } = await renderHealthWidget(
      skills,
      ['old-a', 'old-b'],
      'ok',
      blocked,
    )

    // Assert
    await expect
      .element(
        screen.getByText('2 lock records to prune, 13 need attention', {
          exact: true,
        }),
      )
      .toBeVisible()
  })

  test('shows both actions in the 211x171 px it gets in a 1200x800 window', async () => {
    // Arrange — the second action stood 8px below the edge
    const skills = [makeSkill([makeSymlink('valid'), makeSymlink('broken')])]
    const { screen } = await renderHealthWidget(
      skills,
      ['old-a', 'old-b'],
      'ok',
      [{ name: 'agent-owned', reason: 'agent-copy' }],
      211,
    )

    // Act
    const body = screen.getByTestId('widget-body').element() as HTMLElement
    body.style.height = '171px'

    // Assert
    const bodyBottom = body.getBoundingClientRect().bottom
    for (const name of ['Scan issues', 'Prune lock']) {
      const action = screen.getByRole('button', { name }).element()
      expect(action.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        bodyBottom,
      )
    }
    expect(body.scrollHeight).toBe(body.clientHeight)
  })
})

describe('HealthWidget in a narrow dashboard', () => {
  /** Everything the widget can ask for at once, under its longest percentage. */
  const busySkills = [
    makeSkill([
      ...Array.from({ length: 998 }, () => makeSymlink('valid')),
      makeSymlink('broken'),
      makeSymlink('inaccessible'),
    ]),
  ]

  // 113px and 72px are the default and the smallest widget in the 800px window.
  // The other two are the same widgets beside their 8px scrollbar.
  test.each([
    { widthPx: 113, scan: 'Scan issues', prune: 'Prune lock' },
    { widthPx: 105, scan: 'Scan issues', prune: 'Prune lock' },
    { widthPx: 72, scan: 'Scan', prune: 'Prune' },
    { widthPx: 64, scan: 'Scan', prune: 'Prune' },
  ])(
    'at $widthPx px, both actions stay inside the widget and read "$scan" and "$prune"',
    async ({ widthPx, scan, prune }) => {
      // Arrange / Act
      const { screen } = await renderHealthWidget(
        busySkills,
        ['old-skill'],
        'ok',
        [],
        widthPx,
      )

      // Assert
      const body = screen.getByTestId('widget-body').element()
      const bodyBox = body.getBoundingClientRect()
      expect(body.scrollWidth).toBe(body.clientWidth)
      for (const [name, words] of [
        ['Scan issues', scan],
        ['Prune lock', prune],
      ]) {
        const action = screen.getByRole('button', { name })
        await expect.element(action).toBeVisible()
        const box = action.element().getBoundingClientRect()
        expect(box.left).toBeGreaterThanOrEqual(bodyBox.left + 4)
        expect(box.right).toBeLessThanOrEqual(bodyBox.right - 4)
        action.element().scrollIntoView()
        expect(
          action.element().getBoundingClientRect().bottom,
        ).toBeLessThanOrEqual(bodyBox.bottom)
        expect(readVisibleWords(action.element())).toBe(words)
        expect(action.element().querySelector('svg')?.checkVisibility()).toBe(
          false,
        )
      }
    },
  )

  test('at 260px, both actions show their icon beside both words', async () => {
    // Arrange / Act
    const { screen } = await renderHealthWidget(
      busySkills,
      ['old-skill'],
      'ok',
      [],
      260,
    )

    // Assert
    for (const name of ['Scan issues', 'Prune lock']) {
      const action = screen.getByRole('button', { name }).element()
      expect(readVisibleWords(action)).toBe(name)
      expect(action.querySelector('svg')?.checkVisibility()).toBe(true)
    }
  })
})
