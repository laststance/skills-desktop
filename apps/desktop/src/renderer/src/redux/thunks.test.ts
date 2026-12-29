import { combineReducers, configureStore } from '@reduxjs/toolkit'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { createProtectionStatus } from '@/renderer/src/test-utils/protection'
import type { ProtectionCheckResult } from '@/shared/protection'
import { toAbsolutePath, toSkillName } from '@/shared/types'

import agentsReducer from './slices/agentsSlice'
import protectionReducer from './slices/protectionSlice'
import protectReducer from './slices/protectSlice'
import skillLockReducer from './slices/skillLockSlice'
import skillsReducer from './slices/skillsSlice'
import uiReducer from './slices/uiSlice'
import {
  checkProtectionAfterFocus,
  refreshAllDataAndWait,
  startProtection,
} from './thunks'

const check = vi.fn<() => Promise<ProtectionCheckResult>>()
const adoptSaved = vi.fn()
const getAllSkills = vi.fn(async () => [])

const rex = createProtectionStatus({
  name: toSkillName('rex'),
  path: toAbsolutePath('/home/me/.agents/skills/rex'),
})

/** Create a store with the slices a refresh writes to. */
function createStore(savedNames: string[] = []) {
  return configureStore({
    reducer: combineReducers({
      agents: agentsReducer,
      protect: protectReducer,
      protection: protectionReducer,
      skillLock: skillLockReducer,
      skills: skillsReducer,
      ui: uiReducer,
    }),
    preloadedState: {
      protect: {
        items: savedNames.map((name) => ({ name: toSkillName(name) })),
      },
    },
  })
}

type TestStore = ReturnType<typeof createStore>

/** Run a thunk that only uses the slices of the test store. */
async function run(
  store: TestStore,
  thunk: (dispatch: never, getState: never) => Promise<void>,
): Promise<void> {
  await thunk(store.dispatch as never, store.getState as never)
}

beforeEach(() => {
  check.mockReset()
  adoptSaved.mockReset()
  getAllSkills.mockClear()
  vi.stubGlobal('window', {
    electron: {
      protection: { check, adoptSaved },
      skills: {
        getAll: getAllSkills,
        scanStaleLockEntries: vi.fn(async () => ({ status: 'unavailable' })),
      },
      agents: { getAll: vi.fn(async () => []) },
      source: { getStats: vi.fn(async () => null) },
    },
  })
})

describe('coming back to the window', () => {
  test('reads the list again when a protected skill went missing meanwhile', async () => {
    // Arrange
    const store = createStore()
    check.mockResolvedValue({ records: [rex], unreadableRecords: [] })
    await run(store, startProtection())
    check.mockResolvedValue({
      records: [{ ...rex, state: 'missing' }],
      unreadableRecords: [],
    })

    // Act
    await run(store, checkProtectionAfterFocus())

    // Assert
    expect(store.getState().protection.records[0].state).toBe('missing')
    expect(getAllSkills).toHaveBeenCalledOnce()
  })

  test('leaves the list alone when only a new backup was saved', async () => {
    // Arrange
    const store = createStore()
    check.mockResolvedValue({ records: [rex], unreadableRecords: [] })
    await run(store, startProtection())
    check.mockResolvedValue({
      records: [{ ...rex, versions: [...rex.versions, ...rex.versions] }],
      unreadableRecords: [],
    })

    // Act
    await run(store, checkProtectionAfterFocus())

    // Assert
    expect(store.getState().protection.records[0].versions).toHaveLength(2)
    expect(getAllSkills).not.toHaveBeenCalled()
  })
})

describe('the first check after launch', () => {
  test('hands over saved names first and reads the list again, because protecting changed the folders', async () => {
    // Arrange
    const store = createStore(['rex'])
    const calls: string[] = []
    adoptSaved.mockImplementation(async () => {
      calls.push('adopt')
      return { items: [{ name: 'rex', outcome: 'protected' }] }
    })
    check.mockImplementation(async () => {
      calls.push('check')
      return { records: [rex], unreadableRecords: [] }
    })

    // Act
    await run(store, startProtection())

    // Assert
    expect(calls).toEqual(['adopt', 'check'])
    expect(getAllSkills).toHaveBeenCalledOnce()
    expect(store.getState().protect.items).toEqual([])
  })

  test('still checks when the hand-over fails', async () => {
    // Arrange
    const store = createStore(['rex'])
    adoptSaved.mockRejectedValue(new Error('no answer'))
    check.mockResolvedValue({ records: [rex], unreadableRecords: [] })

    // Act
    await run(store, startProtection())

    // Assert
    expect(store.getState().protection.records).toHaveLength(1)
    expect(store.getState().protect.items).toEqual([{ name: 'rex' }])
  })
})

test('a refresh that is waited for resolves only when the store holds the new state, also when one part fails', async () => {
  // Arrange
  const store = createStore()
  check.mockResolvedValue({ records: [rex], unreadableRecords: [] })
  getAllSkills.mockRejectedValueOnce(new Error('EACCES'))

  // Act
  await refreshAllDataAndWait(store.dispatch as never)

  // Assert
  expect(store.getState().protection.records).toHaveLength(1)
  expect(store.getState().skills.error).toBe('EACCES')
})
