import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render } from 'vitest-browser-react'

import rendererPreferencesReducer from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import skillsReducer from '@/renderer/src/redux/slices/skillsSlice'
import { installLayoutStyles } from '@/renderer/src/test/installLayoutStyles'
import { DEFAULT_SETTINGS } from '@/shared/settings'
import type {
  Agent,
  AgentId,
  AgentName,
  Skill,
  SymlinkInfo,
} from '@/shared/types'
import {
  repositoryId,
  toAbsolutePath,
  toHttpUrl,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

const SOURCE_PATH = toAbsolutePath('/home/user/.agents/skills/task')
const CURSOR_PATH = toAbsolutePath('/home/user/.cursor/skills/task')
const DETAIL_PANEL_TEST_HEIGHT_PX = 280
const DETAIL_DRAG_REGION_HEIGHT_PX = 32
const VISIBLE_BOUNDS_TOLERANCE_PX = 1
const mockWriteText = vi.fn()
const toastErrorMock = vi.fn()
const mockSettingsSet = vi.fn()
let originalClipboardDescriptor: PropertyDescriptor | undefined

const OVERFLOW_AGENT_ROWS = [
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'codex', name: 'Codex' },
  { id: 'gemini-cli', name: 'Gemini CLI' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'github-copilot', name: 'GitHub Copilot' },
  { id: 'cline', name: 'Cline' },
  { id: 'windsurf', name: 'Devin Desktop' },
  { id: 'junie', name: 'Junie' },
  { id: 'antigravity', name: 'Antigravity' },
  { id: 'kiro-cli', name: 'Kiro CLI' },
  { id: 'mcpjam', name: 'MCPJam' },
  { id: 'openclaw', name: 'OpenClaw' },
  { id: 'warp', name: 'Warp' },
  { id: 'devin', name: 'Devin for Terminal' },
] satisfies Array<{ id: AgentId; name: AgentName }>

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}))

vi.mock('./CodePreview', () => ({
  CodePreview: () => <div data-testid="mock-code-preview" />,
}))

/**
 * Build a minimal installed-agent fixture for SkillDetail tests.
 * @param overrides - Agent fields that differ from the default Cursor row.
 * @returns Complete Agent object.
 * @example
 * makeAgent({ id: 'claude-code', name: 'Claude Code' })
 */
function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'cursor',
    name: 'Cursor',
    path: toAbsolutePath('/home/user/.cursor/skills'),
    exists: true,
    skillCount: toSkillCount(1),
    localSkillCount: toSkillCount(0),
    ...overrides,
  }
}

/**
 * Build a minimal skill fixture with one valid Cursor symlink.
 * @returns Complete Skill object.
 * @example
 * makeSkill()
 */
function makeSkill(): Skill {
  const symlinks: SymlinkInfo[] = [
    {
      agentId: 'cursor',
      agentName: 'Cursor',
      status: 'valid',
      targetPath: SOURCE_PATH,
      linkPath: CURSOR_PATH,
      isLocal: false,
    },
  ]

  return {
    name: toSkillName('task'),
    description: 'Task workflow',
    path: SOURCE_PATH,
    symlinkCount: toSymlinkCount(symlinks.length),
    symlinks,
    isSource: true,
    isOrphan: false,
  }
}

/**
 * Build enough Info rows to overflow the fixed-height detail shell used by the regression test.
 * @returns Agents and skill rows that force the Info tab to need vertical scrolling.
 * @example
 * const { agents, skill } = makeOverflowSkillFixture()
 */
function makeOverflowSkillFixture(): { agents: Agent[]; skill: Skill } {
  const agents = OVERFLOW_AGENT_ROWS.map(({ id, name }) =>
    makeAgent({
      id,
      name,
      path: toAbsolutePath(`/home/user/.${id}/skills`),
      skillCount: toSkillCount(1),
    }),
  )
  const symlinks: SymlinkInfo[] = OVERFLOW_AGENT_ROWS.map(({ id, name }) => ({
    agentId: id,
    agentName: name,
    status: 'valid',
    targetPath: SOURCE_PATH,
    linkPath:
      id === 'cursor'
        ? CURSOR_PATH
        : toAbsolutePath(`/home/user/.${id}/skills/task`),
    isLocal: false,
  }))

  return {
    agents,
    skill: {
      ...makeSkill(),
      symlinkCount: toSymlinkCount(symlinks.length),
      symlinks,
    },
  }
}

beforeEach(() => {
  mockWriteText.mockReset()
  mockWriteText.mockResolvedValue(undefined)
  toastErrorMock.mockReset()
  mockSettingsSet.mockReset()
  mockSettingsSet.mockResolvedValue(undefined)
  // Browser mode replaces the preload context bridge — install a fake for
  // the only window.electron.* surface SkillDetail reaches (tab persistence).
  vi.stubGlobal('electron', {
    settings: { set: mockSettingsSet },
  })
  originalClipboardDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    'clipboard',
  )
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mockWriteText },
  })
})

afterEach(() => {
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor)
  } else {
    Reflect.deleteProperty(navigator, 'clipboard')
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/**
 * Render SkillDetail on the Info tab with the smallest real Redux state shape.
 * @param selectedAgentId - Optional selected agent; when present, Location also shows what that agent has.
 * @param skill - Skill fixture rendered in the right detail panel.
 * @param options - Optional installed-agent rows and shell chrome for layout regressions.
 * @returns Render handle and Redux store.
 * @example
 * await renderSkillDetail('cursor' as AgentId, makeSkill(), { withDetailShell: true })
 */
async function renderSkillDetail(
  selectedAgentId: AgentId | null = null,
  skill: Skill = makeSkill(),
  options: { agents?: Agent[]; withDetailShell?: boolean } = {},
) {
  const { default: settingsReducer } =
    await import('@/renderer/src/redux/slices/settingsSlice')
  const { setSettings } =
    await import('@/renderer/src/redux/slices/settingsSlice')
  const { default: agentsReducer } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  const { default: uiReducer, selectAgent } =
    await import('@/renderer/src/redux/slices/uiSlice')
  const { SkillDetail } = await import('./SkillDetail')

  const store = configureStore({
    reducer: {
      skills: skillsReducer,
      settings: settingsReducer,
      rendererPreferences: rendererPreferencesReducer,
      agents: agentsReducer,
      ui: uiReducer,
    },
    preloadedState: {
      rendererPreferences: {
        skillsViewMode: 'list' as const,
        markdownPreviewMode: 'code' as const,
        lastSeenVersion: null,
        inspectorOpen: true,
        inspectorWidthPx: null,
        sidebarWidthPx: null,
        hydrated: true,
      },
      agents: {
        items: options.agents ?? [makeAgent()],
        loading: false,
        error: null,
        agentToDelete: null,
        deleting: false,
      },
    },
  })

  store.dispatch(setSettings({ ...DEFAULT_SETTINGS, defaultSkillTab: 'info' }))
  store.dispatch(selectAgent(selectedAgentId))

  const skillDetail = <SkillDetail skill={skill} />
  const content = options.withDetailShell ? (
    <div
      data-testid="detail-shell"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: `${DETAIL_PANEL_TEST_HEIGHT_PX}px`,
        overflow: 'hidden',
      }}
    >
      <div
        data-testid="detail-drag-region"
        style={{
          flexShrink: 0,
          height: `${DETAIL_DRAG_REGION_HEIGHT_PX}px`,
        }}
      />
      {skillDetail}
    </div>
  ) : (
    skillDetail
  )

  const screen = await render(<Provider store={store}>{content}</Provider>)

  return { screen, store }
}

test('Option-click on the repository keeps the inspected skill open and the focus on the button', async () => {
  // Arrange
  const skill: Skill = {
    ...makeSkill(),
    source: repositoryId('vercel-labs/skills'),
    sourceUrl: toHttpUrl('https://github.com/vercel-labs/skills.git'),
  }
  const { screen, store } = await renderSkillDetail(null, skill)
  const button = screen.getByRole('button', {
    name: 'Filter skills by repository vercel-labs/skills',
  })

  // Act
  await button.click({ modifiers: ['Alt'] })

  // Assert
  await expect.poll(() => store.getState().ui.sourceFilterMode).toBe('exclude')
  expect(store.getState().ui.selectedSources).toEqual(['vercel-labs/skills'])
  await expect.element(button).toHaveFocus()
})

describe('SkillDetail Info path copy', () => {
  test('copies the single source path when no agent is selected', async () => {
    // Arrange
    const { screen } = await renderSkillDetail()

    // Act
    await expect.element(screen.getByText('Path')).toBeInTheDocument()
    await screen.getByRole('button', { name: /^Copy path$/i }).click()

    // Assert
    expect(mockWriteText).toHaveBeenCalledWith(SOURCE_PATH)
    await expect
      .element(screen.getByRole('button', { name: /^Copy path$/i }))
      .toMatchTextContent(/Copied/)
  })

  test('copies source and symlink paths independently in agent view', async () => {
    // Arrange
    const { screen } = await renderSkillDetail('cursor')

    // Act
    await screen
      .getByRole('button', { name: /Copy source files path/i })
      .click()
    await screen.getByRole('button', { name: /Copy Symlink path/i }).click()

    // Assert
    expect(mockWriteText).toHaveBeenNthCalledWith(1, SOURCE_PATH)
    expect(mockWriteText).toHaveBeenNthCalledWith(2, CURSOR_PATH)
  })

  test('names the own copy of the selected agent a local folder beside the shared files', async () => {
    // Arrange: Cursor has its own folder with this name, no link
    const skill = makeSkill()
    skill.symlinks = [
      {
        agentId: 'cursor',
        agentName: 'Cursor',
        status: 'valid',
        linkPath: CURSOR_PATH,
        isLocal: true,
      },
    ]

    // Act
    const { screen } = await renderSkillDetail('cursor', skill)

    // Assert
    await expect
      .element(screen.getByText('Source files', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('Local folder', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('Symlink', { exact: true }))
      .not.toBeInTheDocument()

    // Act
    await screen.getByRole('button', { name: 'Copy local folder path' }).click()

    // Assert
    expect(mockWriteText).toHaveBeenCalledWith(CURSOR_PATH)
  })

  test('toasts when copying the source path fails', async () => {
    // Arrange
    mockWriteText.mockRejectedValueOnce(new Error('copy failed'))
    const { screen } = await renderSkillDetail()

    // Act
    await screen.getByRole('button', { name: /^Copy path$/i }).click()

    // Assert
    expect(mockWriteText).toHaveBeenCalledWith(SOURCE_PATH)
    await expect
      .poll(() => toastErrorMock.mock.calls[0]?.[0])
      .toBe('Failed to copy path')
  })

  test('counts inaccessible symlinks separately in the info summary', async () => {
    // Arrange
    const skill = makeSkill()
    skill.symlinks = [
      {
        agentId: 'cursor',
        agentName: 'Cursor',
        status: 'inaccessible',
        targetPath: SOURCE_PATH,
        linkPath: CURSOR_PATH,
        isLocal: false,
      },
    ]

    // Act
    const { screen } = await renderSkillDetail(null, skill)

    // Assert
    await expect.element(screen.getByText('Valid:')).toBeInTheDocument()
    await expect.element(screen.getByText('Broken:')).toBeInTheDocument()
    await expect.element(screen.getByText('Inaccessible:')).toBeInTheDocument()
    // Scope the count assertion to the Inaccessible row so it cannot pass on a
    // stray "1" rendered elsewhere (e.g. if the count landed in Valid instead).
    const inaccessibleRow = screen
      .getByText('Inaccessible:')
      .element()
      .closest('div')
    expect(inaccessibleRow).toBeInstanceOf(HTMLElement)
    await expect
      .element(inaccessibleRow as HTMLElement)
      .toMatchTextContent(/Inaccessible:\s*1/)
  })

  test('Info names every installed agent and says which ones do not have the skill', async () => {
    // Arrange: Cursor has the skill, Codex is installed without it, Amp is not
    // installed. The agents come sorted by name, as from `scanAgents`.
    const agents = [
      makeAgent({ id: 'amp', name: 'Amp', exists: false }),
      makeAgent({ id: 'codex', name: 'Codex' }),
      makeAgent(),
    ]

    // Act
    const { screen } = await renderSkillDetail(null, makeSkill(), { agents })

    // Assert: in the order of AGENT_DEFINITIONS, like the badges of the card.
    await expect.element(screen.getByText('Codex')).toBeVisible()
    const list = screen
      .getByRole('heading', { name: 'Symlink Status' })
      .element().nextElementSibling
    expect([...(list?.children ?? [])].map((row) => row.textContent)).toEqual([
      'Cursorvalid',
      'Codexmissing',
    ])
  })

  test('keeps Location above Symlink Status and visible at scrollTop 0 when Info overflows', async () => {
    // Arrange — Location sits above Symlink Status; a long status list still
    // overflows the fixed-height shell so chrome clipping stays regression-covered.
    const layoutStyleElement = installLayoutStyles()
    const { agents, skill } = makeOverflowSkillFixture()
    try {
      const { screen } = await renderSkillDetail('cursor', skill, {
        agents,
        withDetailShell: true,
      })
      const detailShell = screen.container.querySelector(
        '[data-testid="detail-shell"]',
      )
      const infoScroller = screen.container.querySelector(
        '[data-skill-info-scroll]',
      )
      const locationHeading = screen.getByText('Location').element()
      const symlinkStatusHeading = screen.getByText('Symlink Status').element()

      expect(detailShell).toBeInstanceOf(HTMLElement)
      expect(infoScroller).toBeInstanceOf(HTMLElement)

      // Assert — DOM order: Location must precede Symlink Status (layout contract)
      expect(
        locationHeading.compareDocumentPosition(symlinkStatusHeading) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()

      // Act — fixed known scroll position (never scrollIntoView: that would also
      // pull a bottom-placed Location into view and hide the regression)
      const scrollPane = infoScroller as HTMLElement
      scrollPane.scrollTop = 0
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve())
      })

      // Assert — at scrollTop 0, Location heading stays inside detail chrome.
      // Path rows may sit just below the fold; the heading is the order-sensitive
      // signal that would fall below the shell if Location were under Status.
      expect(scrollPane.scrollTop).toBe(0)
      expect(scrollPane.scrollHeight).toBeGreaterThan(scrollPane.clientHeight)
      expect(
        Math.round((detailShell as HTMLElement).getBoundingClientRect().height),
      ).toBe(DETAIL_PANEL_TEST_HEIGHT_PX)
      const shellBounds = (detailShell as HTMLElement).getBoundingClientRect()
      const locationBounds = locationHeading.getBoundingClientRect()
      expect(locationBounds.top).toBeGreaterThanOrEqual(
        shellBounds.top - VISIBLE_BOUNDS_TOLERANCE_PX,
      )
      expect(locationBounds.top).toBeLessThanOrEqual(
        shellBounds.bottom + VISIBLE_BOUNDS_TOLERANCE_PX,
      )
    } finally {
      layoutStyleElement.remove()
    }
  })
})

describe('SkillDetail tab switching', () => {
  test('persists the Files tab choice when switching away from the active Info tab', async () => {
    // Arrange
    const { screen } = await renderSkillDetail()

    // Act
    await screen.getByRole('button', { name: 'Files' }).click()

    // Assert
    expect(mockSettingsSet).toHaveBeenCalledWith({ defaultSkillTab: 'files' })
  })

  test('does not re-persist when tapping the tab that is already active', async () => {
    // Arrange
    const { screen } = await renderSkillDetail()

    // Act
    await screen.getByRole('button', { name: 'Info' }).click()

    // Assert
    expect(mockSettingsSet).not.toHaveBeenCalled()
  })
})

describe('SkillDetail orphan skill', () => {
  test('explains the source is missing instead of previewing files for an orphan skill', async () => {
    // Arrange
    const orphanSkill: Skill = { ...makeSkill(), isOrphan: true }

    // Act
    const { screen } = await renderSkillDetail(null, orphanSkill)

    // Assert
    await expect
      .element(screen.getByText('Source skill is missing'))
      .toBeInTheDocument()
  })

  // protects=the user sees where a dead source link leads before a cleanup that cannot be undone; fails_when=the target or the folder that holds the link is missing, or the link is not counted; no_claim=whether the target is deleted or its disk is not connected
  test('names the folder and the missing target of a dead link in the source folder', async () => {
    // Arrange
    const orphanSkill: Skill = {
      ...makeSkill(),
      isSource: false,
      isOrphan: true,
      symlinks: [],
      brokenSourceLink: {
        linkPath: SOURCE_PATH,
        targetPath: toAbsolutePath('/Volumes/work/skills/task'),
      },
    }

    // Act
    const { screen } = await renderSkillDetail(null, orphanSkill)
    await screen.getByRole('button', { name: 'Info' }).click()

    // Assert
    await expect
      .element(
        screen.getByText('Missing target of the link in ~/.agents/skills'),
      )
      .toBeVisible()
    await expect
      .element(screen.getByText('/Volumes/work/skills/task'))
      .toBeVisible()
    await expect
      .element(screen.getByText('~/.agents/skills', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('Broken:1')).toBeVisible()
  })
})

describe('SkillDetail clipboard unavailable', () => {
  test('toasts an error when the Clipboard API is missing entirely', async () => {
    // Arrange
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {},
    })
    const { screen } = await renderSkillDetail()

    // Act
    await screen.getByRole('button', { name: /^Copy path$/i }).click()

    // Assert
    expect(mockWriteText).not.toHaveBeenCalled()
    await expect
      .poll(() => toastErrorMock.mock.calls[0]?.[0])
      .toBe('Failed to copy path')
  })
})

describe('SkillDetail copied feedback timeout', () => {
  test('reverts the Copy button label after the confirmation window elapses', async () => {
    // Arrange
    const { screen } = await renderSkillDetail()

    // Act
    await screen.getByRole('button', { name: /^Copy path$/i }).click()
    await expect
      .element(screen.getByRole('button', { name: /^Copy path$/i }))
      .toMatchTextContent(/Copied/)

    // Assert
    await expect
      .poll(
        () =>
          screen.getByRole('button', { name: /^Copy path$/i }).element()
            .textContent,
        { timeout: 5000, interval: 100 },
      )
      .toBe('Copy')
  }, 10000)
})
