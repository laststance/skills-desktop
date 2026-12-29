import { combineReducers, configureStore } from '@reduxjs/toolkit'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import {
  createProtectionStatus,
  protectSkills,
  setProtectionRecords,
} from '@/renderer/src/test-utils/protection'
import {
  toAbsolutePath,
  toSkillName,
  toSymlinkCount,
  type Skill,
  type SymlinkInfo,
} from '@/shared/types'

import protectionReducer, {
  adoptSavedProtection,
  checkProtection,
  closeProtectDialog,
  collectProtectedAgentSlotPaths,
  dismissUpgradeNotice,
  openProtectDialog,
  selectIsProtected,
  selectProtectedNamesSet,
  selectProtectionByName,
  selectRecordsWithoutCard,
} from './protectionSlice'
import protectReducer from './protectSlice'
import skillsReducer, { fetchSkills } from './skillsSlice'

const adoptSaved = vi.fn()

const SHARED_REX = toAbsolutePath('/home/me/.agents/skills/rex')
const CLAUDE_REX = toAbsolutePath('/home/me/.claude/skills/rex')
const CURSOR_REX = toAbsolutePath('/home/me/.cursor/skills/rex')

/** Build a Local skill `rex` in the shared folder. */
function makeRex(overrides: Partial<Skill> = {}): Skill {
  return {
    name: toSkillName('rex'),
    description: '',
    path: SHARED_REX,
    symlinkCount: toSymlinkCount(0),
    symlinks: [],
    isSource: true,
    isOrphan: false,
    protectableFolders: [SHARED_REX],
    ...overrides,
  }
}

/** Build one agent slot of `rex`. */
function makeSlot(
  agentId: 'claude-code' | 'cursor',
  overrides: Partial<SymlinkInfo>,
): SymlinkInfo {
  return {
    agentId,
    agentName: agentId === 'cursor' ? 'Cursor' : 'Claude Code',
    linkPath: agentId === 'cursor' ? CURSOR_REX : CLAUDE_REX,
    status: 'valid',
    isLocal: false,
    ...overrides,
  }
}

const rootReducer = combineReducers({
  protection: protectionReducer,
  protect: protectReducer,
  skills: skillsReducer,
})

/** Create a store that holds these skills and names from an older version. */
function createStore(skills: Skill[] = [], savedNames: string[] = []) {
  const store = configureStore({
    reducer: rootReducer,
    preloadedState: {
      protect: {
        items: savedNames.map((name) => ({ name: toSkillName(name) })),
      },
    },
  })
  store.dispatch(fetchSkills.fulfilled(skills, 'skills-request'))
  return store
}

beforeEach(() => {
  vi.stubGlobal('window', { electron: { protection: { adoptSaved } } })
  adoptSaved.mockReset()
})

describe('protection of a skill', () => {
  test('offers Protect for a Local skill and nothing for a downloaded one', () => {
    // Arrange
    const downloaded = makeRex({
      name: toSkillName('downloaded'),
      path: toAbsolutePath('/home/me/.agents/skills/downloaded'),
      protectableFolders: undefined,
    })

    // Act
    const protection = selectProtectionByName(
      createStore([makeRex(), downloaded]).getState(),
    )

    // Assert
    expect(protection.get(toSkillName('rex'))).toEqual({
      state: 'unprotected',
      folders: [{ path: SHARED_REX, record: null }],
    })
    expect(protection.has(toSkillName('downloaded'))).toBe(false)
  })

  test('counts a skill with one of two folders protected as protected in part, and still guards it', () => {
    // Arrange
    const rex = makeRex({
      symlinks: [makeSlot('claude-code', { isLocal: true })],
      protectableFolders: [SHARED_REX, CLAUDE_REX],
    })
    const store = createStore([rex])

    // Act
    protectSkills(store, rex)

    // Assert
    const protection = selectProtectionByName(store.getState()).get(rex.name)
    expect(protection?.state).toBe('partly-protected')
    expect(selectIsProtected(store.getState(), rex.name)).toBe(true)
  })

  test('puts Needs repair before Protected when the folders differ', () => {
    // Arrange
    const rex = makeRex({ protectableFolders: [SHARED_REX, CLAUDE_REX] })
    const store = createStore([rex])

    // Act
    setProtectionRecords(store, [
      createProtectionStatus(rex),
      createProtectionStatus(
        { name: rex.name, path: CLAUDE_REX },
        { state: 'needs-repair' },
      ),
    ])

    // Assert
    expect(selectProtectionByName(store.getState()).get(rex.name)?.state).toBe(
      'needs-repair',
    )
    expect([...selectProtectedNamesSet(store.getState())]).toEqual(['rex'])
  })

  test('lists a folder once when an agent folder is a link to the shared folder', () => {
    // Arrange
    const rex = makeRex({ symlinks: [makeSlot('cursor', { isLocal: true })] })
    const store = createStore([rex])

    // Act
    setProtectionRecords(store, [
      createProtectionStatus(rex, { scanPaths: [SHARED_REX, CURSOR_REX] }),
    ])

    // Assert
    const protection = selectProtectionByName(store.getState()).get(rex.name)
    expect(protection?.folders.map(({ path }) => path)).toEqual([SHARED_REX])
    expect(protection?.state).toBe('protected')
  })

  test('does not guard a new folder at the place of a missing one', () => {
    // Arrange
    const rex = makeRex()
    const store = createStore([rex])

    // Act
    setProtectionRecords(store, [
      createProtectionStatus(rex, { state: 'missing' }),
    ])

    // Assert
    expect(selectIsProtected(store.getState(), rex.name)).toBe(false)
    expect(selectRecordsWithoutCard(store.getState())).toHaveLength(1)
  })
})

describe('records without a card', () => {
  test('are missing skills and protected folders the scan dropped, but not before the first scan', () => {
    // Arrange
    const rex = makeRex()
    const store = configureStore({ reducer: rootReducer })
    store.dispatch(fetchSkills.pending('skills-request'))
    setProtectionRecords(store, [createProtectionStatus(rex)])
    const beforeFirstScan = selectRecordsWithoutCard(store.getState())

    // Act
    store.dispatch(fetchSkills.fulfilled([], 'skills-request'))

    // Assert
    expect(beforeFirstScan).toEqual([])
    expect(
      selectRecordsWithoutCard(store.getState()).map(
        ({ skillName }) => skillName,
      ),
    ).toEqual(['rex'])
  })

  test('are empty while every protected skill has its card', () => {
    // Arrange
    const rex = makeRex()
    const store = createStore([rex])

    // Act
    protectSkills(store, rex)

    // Assert
    expect(selectRecordsWithoutCard(store.getState())).toEqual([])
  })
})

describe('entries that stay when an agent folder is deleted', () => {
  test('are protected folders in it, links to protected folders, and links that wait for Restore', () => {
    // Arrange
    const local = makeRex({
      symlinks: [
        makeSlot('claude-code', { isLocal: true }),
        makeSlot('cursor', { targetPath: CLAUDE_REX }),
      ],
      protectableFolders: [CLAUDE_REX],
    })
    const goneTarget = toAbsolutePath('/home/me/.agents/skills/gone')
    // The scan reports no row for a link that waits for Restore.
    const waitingLink = toAbsolutePath('/home/me/.cursor/skills/gone')
    const stranger = makeRex({
      name: toSkillName('other'),
      path: toAbsolutePath('/home/me/.agents/skills/other'),
      symlinks: [
        makeSlot('cursor', {
          linkPath: toAbsolutePath('/home/me/.cursor/skills/other'),
          targetPath: toAbsolutePath('/home/me/.agents/skills/other'),
        }),
        makeSlot('claude-code', { status: 'missing' }),
      ],
    })
    const store = createStore([local, stranger])

    // Act
    setProtectionRecords(store, [
      createProtectionStatus({ name: local.name, path: CLAUDE_REX }),
      createProtectionStatus(
        { name: toSkillName('gone'), path: goneTarget },
        { state: 'missing', waitingLinks: [waitingLink] },
      ),
    ])

    // Assert
    expect(
      collectProtectedAgentSlotPaths(store.getState(), {
        id: 'cursor',
        path: toAbsolutePath('/home/me/.cursor/skills'),
      }),
    ).toEqual([CURSOR_REX, waitingLink])
    expect(
      collectProtectedAgentSlotPaths(store.getState(), {
        id: 'claude-code',
        path: toAbsolutePath('/home/me/.claude/skills'),
      }),
    ).toEqual([CLAUDE_REX])
  })
})

describe('the upgrade from an older version', () => {
  test('hands over the saved names once and forgets the settled ones', async () => {
    // Arrange
    const store = createStore([], ['rex', 'yomiyasu', 'on-another-disk'])
    const items = [
      { name: toSkillName('rex'), outcome: 'protected' as const },
      { name: toSkillName('yomiyasu'), outcome: 'downloaded' as const },
      { name: toSkillName('on-another-disk'), outcome: 'waiting' as const },
      {
        name: toSkillName('on-another-disk'),
        currentName: toSkillName('renamed'),
        outcome: 'protected' as const,
      },
    ]
    adoptSaved.mockResolvedValue({ items })

    // Act
    await store.dispatch(adoptSavedProtection())

    // Assert
    expect(adoptSaved).toHaveBeenCalledExactlyOnceWith({
      skills: [
        { name: 'rex' },
        { name: 'yomiyasu' },
        { name: 'on-another-disk' },
      ],
    })
    expect(store.getState().protect.items).toEqual([
      { name: 'on-another-disk' },
    ])
    expect(store.getState().protection.upgradeItems).toEqual(items)
    store.dispatch(dismissUpgradeNotice())
    expect(store.getState().protection.upgradeItems).toEqual([])
  })

  test('hands over the folder of a saved skill, which finds it after a rename', async () => {
    // Arrange
    const store = configureStore({
      reducer: { protect: protectReducer, protection: protectionReducer },
      preloadedState: {
        protect: {
          items: [
            { name: toSkillName('rex'), identity: { dev: 1, ino: 42 } },
            { name: toSkillName('odd'), identity: { dev: 1, ino: 2 ** 60 } },
          ],
        },
      },
    })
    adoptSaved.mockResolvedValue({ items: [] })

    // Act
    await store.dispatch(adoptSavedProtection())

    // Assert
    expect(adoptSaved).toHaveBeenCalledExactlyOnceWith({
      skills: [{ name: 'rex', folder: { dev: 1, ino: 42 } }, { name: 'odd' }],
    })
  })

  test('keeps every name when the main process does not answer', async () => {
    // Arrange
    const store = createStore([], ['rex'])
    adoptSaved.mockRejectedValue(new Error('no answer'))

    // Act
    await store.dispatch(adoptSavedProtection())

    // Assert
    expect(store.getState().protect.items).toEqual([{ name: 'rex' }])
    expect(store.getState().protection.upgradeItems).toEqual([])
  })

  test('asks for nothing when no name is saved', async () => {
    // Arrange
    const store = createStore()

    // Act
    await store.dispatch(adoptSavedProtection())

    // Assert
    expect(adoptSaved).not.toHaveBeenCalled()
  })
})

test('keeps the last known state when a check fails, so a protected skill never looks unprotected', () => {
  // Arrange
  const rex = makeRex()
  const store = createStore([rex])
  protectSkills(store, rex)

  // Act
  store.dispatch(checkProtection.rejected(new Error('disk full'), 'request'))

  // Assert
  expect(selectIsProtected(store.getState(), rex.name)).toBe(true)
})

test('opens one Protect dialog at a time and closes it', () => {
  // Arrange
  const store = createStore([makeRex()])

  // Act
  store.dispatch(openProtectDialog({ kind: 'skill', name: toSkillName('rex') }))
  const opened = store.getState().protection.dialogTarget
  store.dispatch(closeProtectDialog())

  // Assert
  expect(opened).toEqual({ kind: 'skill', name: 'rex' })
  expect(store.getState().protection.dialogTarget).toBeNull()
})
