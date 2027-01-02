import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { TooltipProvider } from '@/renderer/src/components/ui/tooltip'
import rendererPreferencesReducer from '@/renderer/src/redux/slices/rendererPreferencesSlice'
// These tests measure what fits in a narrow pane, so load the app stylesheet.
import '@/renderer/src/styles/globals.css'
import { paintPage, readContrast } from '@/renderer/src/test-utils/contrast'
import { DEFAULT_SETTINGS } from '@/shared/settings'
import type { Skill } from '@/shared/types'
import {
  toBookmarkCategoryId,
  repositoryId,
  toAbsolutePath,
  toHttpUrl,
  toSearchQuery,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

/** Installed pane in the smallest window: (800 - 272px sidebar) / 2, at x = 272. */
const SMALLEST_PANE = { width: 264, left: 272 }
/** Installed pane in a 1200px window, where the exclusion strip shows names. */
const DEFAULT_PANE = { width: 464, left: 272 }

beforeEach(async () => {
  await page.viewport(800, 600)
  vi.stubGlobal('electron', {
    skills: {
      // Never settles: each test loads its own skills through the reducer.
      getAll: vi.fn(async () => new Promise(() => {})),
      onDeleteProgress: vi.fn(() => (): void => {}),
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.classList.remove('dark')
})

/**
 * Build a skill linked to Cursor, visible in the source view and in Cursor's.
 * @param name - Skill name.
 * @param source - `owner/repo`, or omitted for a skill with no recorded repository.
 * @param hasUrl - False for a repository shown as plain text, with no button.
 * @example makeSkill('tdd', 'mattpocock/skills')
 */
function makeSkill(name: string, source?: string, hasUrl = true): Skill {
  const path = toAbsolutePath(`/Users/test/.agents/skills/${name}`)
  return {
    name: toSkillName(name),
    description: '',
    path,
    symlinkCount: toSymlinkCount(1),
    symlinks: [
      {
        agentId: 'cursor',
        agentName: 'Cursor',
        status: 'valid',
        linkPath: toAbsolutePath(`/Users/test/.cursor/skills/${name}`),
        targetPath: path,
        isLocal: false,
      },
    ],
    isSource: true,
    isOrphan: false,
    ...(source ? { source: repositoryId(source) } : {}),
    ...(source && hasUrl
      ? { sourceUrl: toHttpUrl(`https://github.com/${source}.git`) }
      : {}),
  }
}

/**
 * Render the whole Installed pane, with the real list, at a given size.
 * @param skills - Installed skills.
 * @param pane - Pane width and left offset inside the 800×600 window.
 * @returns Screen, store and the slice modules the tests dispatch from.
 */
async function renderPane(skills: Skill[], pane = DEFAULT_PANE) {
  const [
    ui,
    skillsSlice,
    agentsSlice,
    { default: skillLockReducer },
    { default: bookmarksReducer },
    { default: settingsReducer },
    { default: protectionReducer },
    { listenerMiddleware },
    { MainContent },
  ] = await Promise.all([
    import('@/renderer/src/redux/slices/uiSlice'),
    import('@/renderer/src/redux/slices/skillsSlice'),
    import('@/renderer/src/redux/slices/agentsSlice'),
    import('@/renderer/src/redux/slices/skillLockSlice'),
    import('@/renderer/src/redux/slices/bookmarkSlice'),
    import('@/renderer/src/redux/slices/settingsSlice'),
    import('@/renderer/src/redux/slices/protectionSlice'),
    import('@/renderer/src/redux/listener'),
    import('./MainContent'),
  ])
  const store = configureStore({
    reducer: {
      rendererPreferences: rendererPreferencesReducer,
      ui: ui.default,
      skills: skillsSlice.default,
      skillLock: skillLockReducer,
      agents: agentsSlice.default,
      bookmarks: bookmarksReducer,
      settings: settingsReducer,
      protection: protectionReducer,
    },
    preloadedState: { settings: { ...DEFAULT_SETTINGS } },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware().prepend(listenerMiddleware.middleware),
  })
  const screen = await render(
    <Provider store={store}>
      <TooltipProvider>
        <div
          style={{
            position: 'fixed',
            top: 0,
            height: 600,
            width: pane.width,
            left: pane.left,
          }}
        >
          <MainContent />
        </div>
      </TooltipProvider>
    </Provider>,
  )
  store.dispatch(skillsSlice.fetchSkills.fulfilled(skills, 'skills'))
  const selectCursor = (): void => {
    store.dispatch(
      agentsSlice.fetchAgents.fulfilled(
        [
          {
            id: 'cursor',
            name: 'Cursor',
            path: toAbsolutePath('/Users/test/.cursor/skills'),
            exists: true,
            skillCount: toSkillCount(skills.length),
            localSkillCount: toSkillCount(0),
          },
        ],
        'agents',
      ),
    )
    store.dispatch(ui.selectAgent('cursor'))
  }
  return { screen, store, ui, skillsSlice, selectCursor }
}

/** Names of the cards on screen, top to bottom. */
function getCardNames(): string[] {
  return [...document.querySelectorAll('[data-skill-name]')].map(
    (card) => card.getAttribute('data-skill-name') ?? '',
  )
}

/** Name of the card that holds the keyboard focus, or the focused element's id. */
function getFocusOwner(): string | undefined {
  const active = document.activeElement
  return (
    active?.closest('[data-skill-name]')?.getAttribute('data-skill-name') ??
    active?.id
  )
}

/** Whether an element's whole box lies inside another's, to the pixel. */
function isInside(element: Element, container: Element): boolean {
  const inner = element.getBoundingClientRect()
  const outer = container.getBoundingClientRect()
  return (
    inner.width > 0 &&
    inner.left >= outer.left - 1 &&
    inner.right <= outer.right + 1 &&
    inner.top >= outer.top - 1 &&
    inner.bottom <= outer.bottom + 1
  )
}

describe('repository menu', () => {
  test('Exclude and a repository can be picked with the keyboard while the menu stays open', async () => {
    // Arrange
    const { screen, store } = await renderPane([
      makeSkill('polish', 'pbakaus/impeccable'),
      makeSkill('find-skills', 'vercel-labs/skills'),
      makeSkill('handmade'),
    ])
    const trigger = screen.getByRole('button', {
      name: 'Filter by source repository',
    })
    ;(trigger.element() as HTMLElement).focus()

    // Act — each step waits for the menu to move its focus before Return
    await userEvent.keyboard('{Enter}')
    await expect.element(screen.getByRole('searchbox')).toHaveFocus()
    const steps = [
      // Without a tick `Show all repos` is off, so the nearest item is this one.
      { key: '{ArrowUp}', role: 'menuitem', name: 'Select all repos' },
      { key: '{ArrowUp}', role: 'menuitemradio', name: /^Exclude/ },
      { key: '{End}', role: 'menuitemcheckbox', name: /^Local/ },
      { key: '{ArrowUp}', role: 'menuitemcheckbox', name: /^vercel-labs/ },
    ]
    for (const { key, role, name } of steps) {
      await userEvent.keyboard(key)
      await expect.element(screen.getByRole(role, { name })).toHaveFocus()
      if (role !== 'menuitem') await userEvent.keyboard('{Enter}')
    }

    // Assert
    expect(store.getState().ui.sourceFilterMode).toBe('exclude')
    expect(store.getState().ui.selectedSources).toEqual([
      'Local',
      'vercel-labs/skills',
    ])
    await expect
      .element(screen.getByRole('menuitemradio', { name: /^Exclude/ }))
      .toBeChecked()
    await expect.poll(getCardNames).toEqual(['polish'])
    await userEvent.keyboard('{Escape}')
    await expect
      .element(
        screen.getByRole('button', {
          name: 'Excluding skills from vercel-labs/skills and Local',
        }),
      )
      .toMatchTextContent('2 excluded')
  })

  test('with 25 repositories in the smallest window, Local can be reached while the mode stays on screen', async () => {
    // Arrange
    const repositorySkills = Array.from({ length: 25 }, (_, index) =>
      makeSkill(
        `skill-${index}`,
        `owner-${String(index).padStart(2, '0')}/repo`,
      ),
    )
    const { screen, store } = await renderPane(
      [...repositorySkills, makeSkill('handmade')],
      SMALLEST_PANE,
    )

    // Act
    await screen
      .getByRole('button', { name: 'Filter by source repository' })
      .click()
    const menu = screen.getByRole('dialog', { name: 'Source repository' })
    await expect.element(menu).toBeVisible()
    await userEvent.keyboard('{Enter}{End}')

    // Assert — poll: the menu scales in
    const local = screen.getByRole('menuitemcheckbox', {
      name: 'Local, 1 skill',
    })
    await expect.element(local).toHaveFocus()
    await expect
      .poll(() => isInside(local.element(), menu.element()))
      .toBe(true)
    await expect
      .poll(() => isInside(menu.element(), document.documentElement))
      .toBe(true)
    expect(menu.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      window.innerHeight,
    )
    for (const fixedPart of [
      screen.getByRole('menuitemradio', { name: /^Include/ }),
      screen.getByRole('menuitemradio', { name: /^Exclude/ }),
      screen.getByRole('menuitem', { name: 'Select all repos' }),
      screen.getByRole('searchbox'),
    ]) {
      expect(isInside(fixedPart.element(), menu.element())).toBe(true)
    }
    const rows = screen.getByRole('menu', { name: 'Repositories' }).element()
    expect(rows.clientHeight).toBeGreaterThanOrEqual(3 * 32)
    await userEvent.keyboard('{Enter}')
    expect(store.getState().ui.selectedSources).toEqual(['Local'])
  })

  /** Open the menu with four sources and return its search field. */
  async function openWithFourSources() {
    const pane = await renderPane([
      makeSkill('polish', 'pbakaus/impeccable'),
      makeSkill('azure-ai', 'microsoft/azure-skills'),
      makeSkill('find-skills', 'vercel-labs/skills'),
      makeSkill('handmade'),
    ])
    const trigger = pane.screen.getByRole('button', {
      name: 'Filter by source repository',
    })
    await trigger.click()
    const field = pane.screen.getByRole('searchbox', {
      name: 'Search repositories',
    })
    await expect.element(field).toHaveFocus()
    return { ...pane, trigger, field }
  }

  /** Names of the source rows in the open menu, top to bottom. */
  function getRowNames(): string[] {
    return [...document.querySelectorAll('[role="menuitemcheckbox"]')].map(
      (row) => row.getAttribute('aria-label') ?? '',
    )
  }

  test('typing narrows the rows by any part of the name, and a ticked match filters the list', async () => {
    // Arrange
    const { screen, store } = await openWithFourSources()

    // Act: no name starts with this text, and the case differs.
    await userEvent.keyboard(' SKILLS ')

    // Assert
    await expect
      .poll(getRowNames)
      .toEqual([
        'microsoft/azure-skills, 1 skill',
        'vercel-labs/skills, 1 skill',
      ])

    // Act
    await screen.getByRole('menuitemcheckbox', { name: /^vercel-labs/ }).click()
    await expect.poll(getCardNames).toEqual(['find-skills'])
    // The pointer took the focus to the row. The next keys still go to the field.
    await userEvent.keyboard('{Backspace}x')

    // Assert: the ticked row is hidden, its tick is not gone.
    await expect
      .element(screen.getByRole('status'))
      .toMatchTextContent('No repos match “SKILLSx”')
    await expect.element(screen.getByRole('searchbox')).toHaveFocus()
    expect(store.getState().ui.selectedSources).toEqual(['vercel-labs/skills'])
    await expect.poll(getCardNames).toEqual(['find-skills'])
  })

  test('finds the skills with no repository under Local', async () => {
    // Arrange
    await openWithFourSources()

    // Act
    await userEvent.keyboard('loc')

    // Assert
    await expect.poll(getRowNames).toEqual(['Local, 1 skill'])
  })

  test('"Select all repos" ticks every repository, also those that the text hides', async () => {
    // Arrange
    const { screen, store } = await openWithFourSources()
    await userEvent.keyboard('vercel')
    await expect.poll(getRowNames).toEqual(['vercel-labs/skills, 1 skill'])

    // Act
    await screen.getByRole('menuitem', { name: 'Select all repos' }).click()

    // Assert
    expect(store.getState().ui.selectedSources).toEqual([
      'microsoft/azure-skills',
      'pbakaus/impeccable',
      'vercel-labs/skills',
    ])
  })

  test('the arrow keys stop at the field between the actions and the rows', async () => {
    // Arrange
    const { screen } = await openWithFourSources()
    const field = screen.getByRole('searchbox')
    const firstRow = screen.getByRole('menuitemcheckbox', {
      name: /^microsoft/,
    })
    const lastAction = screen.getByRole('menuitem', {
      name: 'Select all repos',
    })

    for (const [key, next] of [
      ['{ArrowDown}', firstRow],
      ['{ArrowUp}', field],
      ['{ArrowUp}', lastAction],
      ['{ArrowDown}', field],
      ['{Enter}', firstRow],
    ] as const) {
      // Act
      await userEvent.keyboard(key)

      // Assert
      await expect.element(next).toHaveFocus()
    }
  })

  test('Tab and Shift+Tab go round the modes, the field and the rows', async () => {
    // Arrange
    const { screen } = await openWithFourSources()
    const field = screen.getByRole('searchbox')
    const firstMode = screen.getByRole('menuitemradio', { name: /^Include/ })
    const firstRow = screen.getByRole('menuitemcheckbox', {
      name: /^microsoft/,
    })

    for (const [key, next] of [
      ['{Tab}', firstRow],
      ['{Tab}', firstMode],
      ['{Tab}', field],
      ['{Shift>}{Tab}{/Shift}', firstMode],
      ['{Shift>}{Tab}{/Shift}', firstRow],
      ['{Shift>}{Tab}{/Shift}', field],
    ] as const) {
      // Act
      await userEvent.keyboard(key)

      // Assert
      await expect.element(next).toHaveFocus()
    }

    // Act: without a match there are no rows to go to.
    await userEvent.keyboard('zzz{Tab}')

    // Assert
    await expect.element(firstMode).toHaveFocus()
  })

  test('a long text without a match takes one line of the menu', async () => {
    // Arrange
    const { screen, field } = await openWithFourSources()
    const pasted = `https://github.com/${'vercel-labs/'.repeat(20)}skills`

    // Act
    await field.fill(pasted)

    // Assert: cut on screen, whole for screen readers.
    const status = screen.getByRole('status')
    await expect
      .element(status)
      .toMatchTextContent(`No repos match “${pasted}”`)
    expect(status.element().getBoundingClientRect().height).toBeLessThan(40)
  })

  test('Space is text in the field and ticks a row right after it', async () => {
    // Arrange
    const { screen, store, field } = await openWithFourSources()

    // Act: Radix would ignore Space on a row for a second after it saw one.
    await userEvent.keyboard('skills {ArrowDown} ')

    // Assert
    await expect.element(field).toHaveValue('skills ')
    await expect
      .element(screen.getByRole('menuitemcheckbox', { name: /^microsoft/ }))
      .toBeChecked()
    expect(store.getState().ui.selectedSources).toEqual([
      'microsoft/azure-skills',
    ])
  })

  test('Escape empties the field first and closes the menu second, and the menu opens empty again', async () => {
    // Arrange
    const { screen, trigger, field } = await openWithFourSources()
    await userEvent.keyboard('vercel{ArrowDown}')

    // Act + Assert
    await userEvent.keyboard('{Escape}')
    await expect.element(field).toHaveValue('')
    await expect.element(field).toHaveFocus()
    await expect.poll(() => getRowNames().length).toBe(4)

    // Act + Assert
    await userEvent.keyboard('{Escape}')
    await expect.element(field).not.toBeInTheDocument()
    await expect.element(trigger).toHaveFocus()

    // Act: close with text in the field, by a click outside.
    await trigger.click()
    await userEvent.keyboard('vercel')
    await expect.poll(() => getRowNames().length).toBe(1)
    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    )
    await expect.element(field).not.toBeInTheDocument()
    await trigger.click()

    // Assert
    await expect.element(screen.getByRole('searchbox')).toHaveValue('')
    await expect.poll(() => getRowNames().length).toBe(4)
  })

  test('no menu holds the text field, which screen readers would not reach there', async () => {
    // Arrange
    const { screen, field } = await openWithFourSources()

    // Assert
    expect(field.element().closest('[role="menu"]')).toBeNull()
    for (const item of screen.getByRole('menuitemradio').elements()) {
      expect(item.closest('[role="menu"]')).not.toBeNull()
    }
    for (const row of screen.getByRole('menuitemcheckbox').elements()) {
      expect(row.closest('[role="menu"]')).not.toBeNull()
    }
  })

  test('a mouse at rest on a row never takes the focus from the field while the rows move', async () => {
    // Arrange: a click leaves the pointer on the last repository.
    const { screen, store } = await openWithFourSources()
    const row = screen.getByRole('menuitemcheckbox', { name: /^vercel-labs/ })
    await row.click()
    await expect.element(row).toBeChecked()

    // Act: the row stays and moves to the top, away from the pointer.
    await userEvent.keyboard('vercel')
    await expect.poll(getRowNames).toEqual(['vercel-labs/skills, 1 skill'])
    await new Promise((resolve) => setTimeout(resolve, 300))

    // Assert
    await expect.element(screen.getByRole('searchbox')).toHaveFocus()
    await userEvent.keyboard('{Backspace}')
    await expect.element(screen.getByRole('searchbox')).toHaveValue('verce')
    expect(store.getState().ui.selectedSources).toEqual(['vercel-labs/skills'])
  })

  test('the field gets the focus back when the pointer leaves the rows', async () => {
    // Arrange
    const { screen, field } = await openWithFourSources()
    const row = screen.getByRole('menuitemcheckbox', { name: /^vercel-labs/ })
    await row.hover()
    await expect.element(row).toHaveFocus()

    // Act
    await screen.getByText('Source repository', { exact: true }).hover()

    // Assert
    await expect.element(field).toHaveFocus()
  })

  test('Japanese input stays in the field, no key of it jumps to a row', async () => {
    // Arrange
    const { screen, field } = await openWithFourSources()

    // Act: "e" would jump to `Exclude`.
    field.element().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'e',
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 100))

    // Assert
    await expect.element(field).toHaveFocus()
    await expect
      .element(screen.getByRole('menuitemradio', { name: /^Exclude/ }))
      .not.toHaveFocus()
  })

  test('selecting text with the mouse and letting go over a row does not tick the row', async () => {
    // Arrange
    const { screen, store, field } = await openWithFourSources()
    await userEvent.keyboard('skills')

    // Act
    await userEvent.dragAndDrop(
      field,
      screen.getByRole('menuitemcheckbox', { name: /^microsoft/ }),
    )

    // Assert
    await expect.poll(getRowNames).toHaveLength(2)
    expect(store.getState().ui.selectedSources).toEqual([])
  })

  test('the clear button in the field brings all rows back and leaves the focus there', async () => {
    // Arrange
    const { field } = await openWithFourSources()
    await userEvent.keyboard('vercel')
    await expect.poll(getRowNames).toHaveLength(1)
    const { width, height } = field.element().getBoundingClientRect()

    // Act: Chromium draws the button, it is no element of its own.
    await field.click({ position: { x: width - 20, y: height / 2 } })

    // Assert
    await expect.element(field).toHaveValue('')
    await expect.element(field).toHaveFocus()
    await expect.poll(getRowNames).toHaveLength(4)
  })

  test('after "Select all repos" turned itself off, the arrow keys go on from its place', async () => {
    // Arrange
    const { screen, field } = await openWithFourSources()
    await userEvent.keyboard('{ArrowUp}{Enter}')
    await expect
      .element(screen.getByRole('menuitem', { name: 'Select all repos' }))
      .toBeDisabled()

    // Act + Assert
    await userEvent.keyboard('{ArrowDown}')
    await expect.element(field).toHaveFocus()
    await userEvent.keyboard('{ArrowUp}')
    await expect
      .element(screen.getByRole('menuitem', { name: 'Show all repos' }))
      .toHaveFocus()
  })

  test('the Enter that opened the menu does not tick a row while it is held down', async () => {
    // Arrange
    const { store, field } = await openWithFourSources()

    // Act
    field.element().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
        bubbles: true,
        cancelable: true,
      }),
    )

    // Assert
    await expect.element(field).toHaveFocus()
    expect(store.getState().ui.selectedSources).toEqual([])
  })

  test('typing at the end of a long list shows the matches from the first one', async () => {
    // Arrange
    const { screen } = await renderPane(
      Array.from({ length: 40 }, (_, index) =>
        makeSkill(
          `skill-${index}`,
          `owner-${String(index).padStart(2, '0')}/repo`,
        ),
      ),
    )
    await screen
      .getByRole('button', { name: 'Filter by source repository' })
      .click()
    await userEvent.keyboard('{Enter}{End}')
    const rows = screen.getByRole('menu', { name: 'Repositories' })
    await expect.poll(() => rows.element().scrollTop).toBeGreaterThan(0)

    // Act: every row matches, more than fit.
    await userEvent.keyboard('owner-')

    // Assert
    await expect.element(screen.getByRole('searchbox')).toHaveValue('owner-')
    await expect.poll(() => rows.element().scrollTop).toBe(0)
  })

  test('"Select all repos" is unavailable in Exclude, where it would hide every repository', async () => {
    // Arrange
    const { screen, store, ui } = await renderPane([
      makeSkill('polish', 'pbakaus/impeccable'),
    ])
    store.dispatch(ui.setSourceFilterMode('exclude'))

    // Act
    await screen
      .getByRole('button', { name: 'Filter by source repository' })
      .click()

    // Assert
    await expect
      .element(screen.getByRole('menuitem', { name: 'Select all repos' }))
      .toBeDisabled()
  })

  test('the hint and the count stay as readable as the row name on the highlighted row', async () => {
    // Arrange — the color tokens exist only under a theme class
    document.documentElement.classList.add('dark')
    const { screen } = await renderPane([makeSkill('tdd', 'mattpocock/skills')])
    await screen
      .getByRole('button', { name: 'Filter by source repository' })
      .click()

    for (const [row, rightText] of [
      [screen.getByRole('menuitemradio', { name: /^Exclude/ }), 'hide ticked'],
      [
        screen.getByRole('menuitemcheckbox', {
          name: 'mattpocock/skills, 1 skill',
        }),
        '1',
      ],
    ] as const) {
      // Act
      await row.hover()

      // Assert — the row color fades in, so wait until both agree
      await expect.element(row).toHaveAttribute('data-highlighted')
      await expect
        .poll(
          () =>
            getComputedStyle(
              row.getByText(rightText, { exact: true }).element(),
            ).color,
        )
        .toBe('oklch(0.12 0 0)')
      await expect
        .poll(() => getComputedStyle(row.element()).color)
        .toBe('oklch(0.12 0 0)')
    }
  })
})

describe('exclusion strip', () => {
  test('names the excluded sources, counts the hidden skills, and Clear brings them back', async () => {
    // Arrange
    const { screen, store, ui } = await renderPane([
      makeSkill('polish', 'pbakaus/impeccable'),
      makeSkill('find-skills', 'vercel-labs/skills'),
      makeSkill('handmade'),
    ])

    // Act
    store.dispatch(ui.setSourceFilterMode('exclude'))
    store.dispatch(
      ui.setSelectedSources(['Local', repositoryId('pbakaus/impeccable')]),
    )

    // Assert
    const strip = screen.getByTestId('source-exclusion-strip')
    await expect
      .element(strip)
      .toMatchTextContent(
        'Showing skills except pbakaus/impeccable and Local · 2 hidden',
      )
    await expect.poll(getCardNames).toEqual(['find-skills'])

    // Act
    await strip.getByRole('button', { name: 'Clear' }).click()

    // Assert
    await expect
      .poll(getCardNames)
      .toEqual(['find-skills', 'handmade', 'polish'])
    expect(store.getState().ui.sourceFilterMode).toBe('include')
    expect(screen.getByTestId('source-exclusion-strip').query()).toBeNull()
  })

  test('in the smallest pane, three long repository names never push out the count or Clear', async () => {
    // Arrange
    const longNames = [
      'a-very-long-organization/an-extremely-long-repository-name',
      'another-long-organization/another-extremely-long-repository',
      'third-long-organization/the-longest-repository-name-of-all',
    ]
    const { screen, store, ui } = await renderPane(
      longNames.map((name, index) => makeSkill(`skill-${index}`, name)),
      SMALLEST_PANE,
    )

    // Act
    store.dispatch(ui.setSourceFilterMode('exclude'))
    store.dispatch(ui.setSelectedSources(longNames.map(repositoryId)))

    // Assert
    const strip = screen.getByTestId('source-exclusion-strip')
    await expect.element(strip).toBeVisible()
    const count = strip.getByText('3 hidden').element()
    const clear = strip.getByRole('button', { name: 'Clear' }).element()
    expect(isInside(count, strip.element())).toBe(true)
    expect(count.scrollWidth).toBeLessThanOrEqual(count.clientWidth)
    expect(isInside(clear, strip.element())).toBe(true)
    // One line of text: the names are for screen readers here, not wrapped.
    expect(count.getBoundingClientRect().height).toBeLessThan(25)
    await expect
      .element(strip)
      .toMatchTextContent('Showing skills except a-very-long-organization')
  })

  test('keeps one pill for more than three included sources and names Local in it', async () => {
    // Arrange
    const names = ['a/one', 'b/two', 'c/three']
    const { screen, store, ui } = await renderPane([
      ...names.map((name, index) => makeSkill(`skill-${index}`, name)),
      makeSkill('handmade'),
    ])

    // Act
    store.dispatch(ui.setSelectedSources([...names.map(repositoryId), 'Local']))

    // Assert
    await expect
      .element(screen.getByTestId('source-filter-pill'))
      .toMatchTextContent('Showing skills from 3 repos and Local')
  })
})

describe('Option-click on a repository name', () => {
  const repositoryButton = (name: string) =>
    page.getByRole('button', { name: `Filter skills by repository ${name}` })

  test('hides that repository and moves focus to the next card with a repository button', async () => {
    // Arrange — "c-text" has a repository without a URL, so no button
    const { store } = await renderPane([
      makeSkill('a-first', 'stay/repo'),
      makeSkill('b-leaves', 'noisy/repo'),
      makeSkill('c-text', 'plain/repo', false),
      makeSkill('d-next', 'stay/repo'),
    ])

    // Act
    await repositoryButton('noisy/repo').click({ modifiers: ['Alt'] })

    // Assert
    await expect.poll(getFocusOwner).toBe('d-next')
    expect(document.activeElement).toHaveAttribute('data-source-filter')
    expect(getCardNames()).toEqual(['a-first', 'c-text', 'd-next'])
    expect(store.getState().ui.sourceFilterMode).toBe('exclude')
    // The card itself was not opened or ticked.
    expect(store.getState().skills.selectedSkill).toBeNull()
  })

  test('moves focus back to the previous card when the last one leaves', async () => {
    // Arrange
    await renderPane([
      makeSkill('a-first', 'stay/repo'),
      makeSkill('b-leaves', 'noisy/repo'),
    ])

    // Act
    await repositoryButton('noisy/repo').click({ modifiers: ['Alt'] })

    // Assert
    await expect.poll(getFocusOwner).toBe('a-first')
  })

  test('scrolls to the next card with a repository button when it is off screen', async () => {
    // Arrange — twenty skills with no repository sit between the two buttons
    const between = Array.from({ length: 20 }, (_, index) =>
      makeSkill(`b-${String(index).padStart(2, '0')}`),
    )
    await renderPane([
      makeSkill('a-leaves', 'noisy/repo'),
      ...between,
      makeSkill('c-far', 'stay/repo'),
    ])
    expect(getCardNames()).not.toContain('c-far')

    // Act
    await repositoryButton('noisy/repo').click({ modifiers: ['Alt'] })

    // Assert
    await expect.poll(getFocusOwner).toBe('c-far')
  })

  test('moves focus to the pane when no remaining card has a repository button', async () => {
    // Arrange
    await renderPane([
      makeSkill('a-leaves', 'noisy/repo'),
      makeSkill('handmade'),
    ])

    // Act
    await repositoryButton('noisy/repo').click({ modifiers: ['Alt'] })

    // Assert
    await expect.poll(getFocusOwner).toBe('main-content')
  })

  test('moves focus to "Show it" when the list becomes empty', async () => {
    // Arrange
    const { screen } = await renderPane([makeSkill('only', 'noisy/repo')])

    // Act
    await repositoryButton('noisy/repo').click({ modifiers: ['Alt'] })

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Show it' }))
      .toHaveFocus()
  })
})

describe('empty list behind the repository filter', () => {
  test('"Show it" brings back the announced match, keeps the search text and the keyboard', async () => {
    // Arrange
    const { screen, store, ui } = await renderPane([
      makeSkill('tdd', 'mattpocock/skills'),
      makeSkill('polish', 'pbakaus/impeccable'),
    ])
    store.dispatch(ui.excludeSource(repositoryId('mattpocock/skills')))
    store.dispatch(ui.setSearchQuery(toSearchQuery('tdd')))
    await expect
      .element(screen.getByText('No skills match “tdd”'))
      .toBeVisible()
    await expect
      .element(screen.getByText('1 match is hidden by the repository filter'))
      .toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Show it' }).click()

    // Assert
    await expect.poll(getCardNames).toEqual(['tdd'])
    expect(store.getState().ui.searchQuery).toBe('tdd')
    expect(getFocusOwner()).toBe('main-content')
  })

  test('without search text it counts the hidden skills and offers only "Show them"', async () => {
    // Arrange
    const { screen, store, ui } = await renderPane([
      makeSkill('polish', 'pbakaus/impeccable'),
      makeSkill('critique', 'pbakaus/impeccable'),
    ])

    // Act
    store.dispatch(ui.excludeSource(repositoryId('pbakaus/impeccable')))

    // Assert
    await expect
      .element(screen.getByText('2 skills are hidden by the repository filter'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Show them' }))
      .toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Clear search' }).query(),
    ).toBeNull()
  })

  test('offers "Show it" instead of blaming the category when the exclusion hides the only match', async () => {
    // Arrange
    const { screen, store, ui } = await renderPane([
      makeSkill('polish', 'pbakaus/impeccable'),
      makeSkill('handmade'),
    ])
    const { addBookmark, assignBookmarkCategory } =
      await import('@/renderer/src/redux/slices/bookmarkSlice')
    store.dispatch(
      addBookmark({
        name: toSkillName('polish'),
        repo: repositoryId('pbakaus/impeccable'),
        url: toHttpUrl('https://github.com/pbakaus/impeccable'),
      }),
    )
    store.dispatch(
      assignBookmarkCategory({
        name: toSkillName('polish'),
        categoryId: toBookmarkCategoryId('frontend-design'),
      }),
    )
    store.dispatch(
      ui.setBookmarkCategoryFilter({
        surface: 'installed',
        id: 'frontend-design',
      }),
    )

    // Act
    store.dispatch(ui.excludeSource(repositoryId('pbakaus/impeccable')))

    // Assert
    await expect
      .element(screen.getByText('1 skill is hidden by the repository filter'))
      .toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Clear category filter' }).query(),
    ).toBeNull()
  })

  test('a search miss the repository filter did not cause never mentions that filter', async () => {
    // Arrange
    const { screen, store, ui } = await renderPane([
      makeSkill('polish', 'pbakaus/impeccable'),
      makeSkill('handmade'),
    ])
    store.dispatch(ui.excludeSource(repositoryId('pbakaus/impeccable')))

    // Act
    store.dispatch(ui.setSearchQuery(toSearchQuery('no such skill')))

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Clear search' }))
      .toBeVisible()
    expect(screen.getByText(/repository filter/).query()).toBeNull()
  })

  test('both buttons can be scrolled to in the smallest window under an agent and three repository pills', async () => {
    // Arrange
    const names = ['a/one', 'b/two', 'c/three']
    const { screen, store, ui, selectCursor } = await renderPane(
      [
        ...names.map((name, index) => makeSkill(`skill-${index}`, name)),
        makeSkill('handmade'),
      ],
      SMALLEST_PANE,
    )
    selectCursor()
    store.dispatch(ui.setSelectedSources(names.map(repositoryId)))
    store.dispatch(ui.setSearchQuery(toSearchQuery('handmade')))

    for (const name of ['Show it', 'Clear search']) {
      const button = screen.getByRole('button', { name })
      await expect.element(button).toBeInTheDocument()

      // Act — only a scroll container can move it
      button.element().scrollIntoView({ block: 'nearest' })

      // Assert
      const scroller = button.element().closest('.overflow-y-auto')!
      await expect.poll(() => isInside(button.element(), scroller)).toBe(true)
      expect(scroller.getBoundingClientRect().bottom).toBeLessThanOrEqual(600)
    }
    expect(document.getElementById('main-content')!.scrollTop).toBe(0)
  })
})

test('the bulk delete dialog names the excluded sources and leaves their ticked skills out', async () => {
  // Arrange — both rows are ticked, then one is excluded
  const { screen, store, ui, skillsSlice } = await renderPane([
    makeSkill('polish', 'pbakaus/impeccable'),
    makeSkill('find-skills', 'vercel-labs/skills'),
  ])
  store.dispatch(
    skillsSlice.selectAll([toSkillName('polish'), toSkillName('find-skills')]),
  )
  store.dispatch(ui.excludeSource(repositoryId('pbakaus/impeccable')))

  // Act
  await screen
    .getByRole('button', { name: /^Move .* skill to app trash$/ })
    .click()

  // Assert
  const dialog = screen.getByRole('dialog')
  await expect
    .element(dialog)
    .toMatchTextContent(
      'Skills from pbakaus/impeccable are excluded and not affected.',
    )
  expect(store.getState().ui.bulkConfirm?.skillNames).toEqual(['find-skills'])
})

test('the smallest window shows the whole search field with its focus ring', async () => {
  // Arrange
  const { screen } = await renderPane(
    [makeSkill('tdd', 'mattpocock/skills')],
    SMALLEST_PANE,
  )
  const field = screen.getByRole('combobox', { name: 'Search skills' })

  // Act
  await field.click()

  // Assert — the pane keeps its 16px padding on the right of the field
  const right = field.element().getBoundingClientRect().right
  expect(right).toBeLessThanOrEqual(
    SMALLEST_PANE.left + SMALLEST_PANE.width - 16,
  )
})

/** Make a skill whose folder is gone, so that only its link to Cursor is left. */
function makeOrphan(name: string): Skill {
  const skill = makeSkill(name)
  return {
    ...skill,
    isSource: false,
    isOrphan: true,
    symlinks: skill.symlinks.map((link) => ({ ...link, status: 'broken' })),
  }
}

test.each([
  /^Filter by source repository|^All repos/,
  /^Skill type filter/,
  /^Orphan view/,
])('the filter button %s stays readable under the pointer', async (name) => {
  // Arrange — the type menu shows in an agent view, the Orphan button does not
  onTestFinished(paintPage('dark'))
  const { screen, selectCursor } = await renderPane([
    makeSkill('tdd', 'mattpocock/skills'),
    makeOrphan('gone'),
  ])
  if (name.source.includes('type')) selectCursor()
  const button = screen.getByRole('button', { name })

  // Act
  await button.hover()
  await vi.waitFor(() => expect(button.element().matches(':hover')).toBe(true))

  // Assert
  expect(await readContrast(button.element())).toBeGreaterThanOrEqual(4.5)
})

test('the Orphan button counts an orphan that a refresh finds while its view is open', async () => {
  // Arrange
  const { screen, store, skillsSlice } = await renderPane([makeOrphan('gone')])
  await screen
    .getByRole('button', { name: 'Orphan view, show 1 orphaned skill' })
    .click()

  // Act
  store.dispatch(
    skillsSlice.fetchSkills.fulfilled(
      [makeOrphan('gone'), makeOrphan('lost')],
      'refresh',
    ),
  )

  // Assert
  await expect
    .element(
      screen.getByRole('button', {
        name: 'Orphan view on, showing 2 orphans — show source skills',
      }),
    )
    .toBeVisible()
})

test('the skill type button names the type the user switches to', async () => {
  // Arrange
  const { screen, store, ui, selectCursor } = await renderPane([
    makeSkill('tdd', 'mattpocock/skills'),
  ])
  selectCursor()
  store.dispatch(ui.setSkillTypeFilter('symlinked'))
  const button = screen.getByRole('button', { name: /^Skill type filter/ })
  await expect.element(button).toMatchTextContent('Symlinked')

  // Act
  store.dispatch(ui.setSkillTypeFilter('local'))

  // Assert
  await expect.element(button).toMatchTextContent('Local')
})
