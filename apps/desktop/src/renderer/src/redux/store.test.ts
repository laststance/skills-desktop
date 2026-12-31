import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  PERSIST_STATE_VERSION,
  PERSIST_STORAGE_KEY,
  THEME_PRESETS,
  RENDERER_PREFERENCES_STORAGE_KEY,
} from '@/shared/constants'
import type {
  AgentId,
  FilesystemEntryIdentity,
  Skill,
  SkillName,
  SymlinkInfo,
} from '@/shared/types'
import {
  toUnixTimestampMs,
  toBookmarkCategoryId,
  repositoryId,
  toAbsolutePath,
  toFileSizeBytes,
  toSearchQuery,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

import type { MigratableState } from './migrations'
import {
  clearSelection,
  fetchSkills,
  toggleSelection,
} from './slices/skillsSlice'
import type { SourceFilterMode, SourceKey } from './slices/uiSlice'
import {
  clearSelectedSources,
  selectAgent,
  setBulkConfirm,
  setSearchQuery,
  setSelectedSources,
  setSkillTypeFilter,
  setSourceFilterMode,
} from './slices/uiSlice'

/**
 * Regression tests for the full theme migration chain. Every user upgrading
 * from a pre-chroma release runs this path exactly once, and a silent
 * failure corrupts localStorage for that user forever. These tests pin the
 * end-state contract so future theme refactors cannot regress it.
 *
 * Each `migrate(state, 0)` call walks v0 → v1 → v2 → v3, so the expected
 * shape below is the post-chain (v3) shape including `modePreference`,
 * which v2 → v3 seeds from `state.mode`.
 */
async function migrate(
  state: Record<string, unknown> | null | undefined,
  oldVersion: number,
) {
  const { migrateState } = await import('./migrations')
  return migrateState(state as MigratableState, oldVersion)
}

describe('migrateState (v0 → v3 theme chain)', () => {
  test('upgrades a legacy color preset (cyan dark) into the full current theme shape', async () => {
    // Arrange
    const state = {
      theme: {
        hue: 195,
        mode: 'dark',
        preset: 'cyan',
        presetType: 'color',
      },
    }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme).toEqual({
      hue: 195,
      chroma: 0.16,
      mode: 'dark',
      modePreference: 'dark',
      preset: 'cyan',
    })
  })

  test('upgrades a legacy neutral preset (neutral-light) into the full current theme shape', async () => {
    // Arrange
    const state = {
      theme: {
        hue: 0,
        mode: 'light',
        preset: 'neutral-light',
        presetType: 'neutral',
      },
    }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme).toEqual({
      hue: 0,
      chroma: 0,
      mode: 'light',
      modePreference: 'light',
      preset: 'neutral-light',
    })
  })

  test('rescues a preset name that was renamed away to neutral-dark', async () => {
    // Arrange — simulates a user whose persisted state has a preset name that
    // was later removed or renamed (plan proposed `mono-dark` which was never
    // shipped; this guards against that class of drift).
    const state = {
      theme: {
        hue: 0,
        mode: 'dark',
        preset: 'mono-dark',
        presetType: 'neutral',
      },
    }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme?.preset).toBe('neutral-dark')
  })

  test('rescues a missing preset field to neutral-dark', async () => {
    // Arrange
    const state = {
      theme: { hue: 0, mode: 'dark', presetType: 'neutral' },
    }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme?.preset).toBe('neutral-dark')
  })

  test('drops a null theme slot so the reducer initial state takes over', async () => {
    // Arrange
    const state = { theme: null }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme).toBeUndefined()
  })

  test('drops a non-object theme slot from tampered storage', async () => {
    // Arrange
    const state = { theme: 'garbage' }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme).toBeUndefined()
  })

  test('leaves an undefined theme slot alone instead of fabricating one', async () => {
    // Arrange
    const state = {}

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme).toBeUndefined()
  })

  test('preserves a tampered current-schema theme when the stored version already matches', async () => {
    // Arrange — storage-middleware guarantees migrate is only called when
    // versions differ, but if someone tampered with the stored `version` field
    // we must not overwrite a valid current-schema state with legacy defaults.
    const { PERSIST_STATE_VERSION } = await import('@/shared/constants')
    const currentState = {
      theme: {
        hue: 195,
        chroma: 0.18,
        mode: 'dark',
        modePreference: 'dark',
        preset: 'cyan',
      },
    }

    // Act
    const result = await migrate(currentState, PERSIST_STATE_VERSION)

    // Assert
    expect(result.theme).toEqual(currentState.theme)
  })

  test('repairs a non-numeric hue to a safe 0', async () => {
    // Arrange
    const state = {
      theme: {
        hue: 'not-a-number',
        mode: 'dark',
        preset: 'neutral-dark',
        presetType: 'neutral',
      },
    }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme?.hue).toBe(0)
  })

  test('repairs an invalid mode to dark', async () => {
    // Arrange
    const state = {
      theme: {
        hue: 0,
        mode: 'purple',
        preset: 'neutral-dark',
        presetType: 'neutral',
      },
    }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme?.mode).toBe('dark')
  })

  test('paints a legacy color preset with full chroma', async () => {
    // Arrange
    const state = {
      theme: {
        hue: 300,
        mode: 'dark',
        preset: 'violet',
        presetType: 'color',
      },
    }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme?.chroma).toBe(0.16)
  })

  test('leaves a legacy neutral preset (or missing presetType) grayscale', async () => {
    // Arrange
    const state = {
      theme: { hue: 0, mode: 'dark', preset: 'neutral-dark' },
    }

    // Act
    const result = await migrate(state, 0)

    // Assert
    expect(result.theme?.chroma).toBe(0)
  })

  test('keeps every shipped preset name selectable after migration', async () => {
    // Act & Assert — regression guard: if a future refactor removes a preset
    // key from THEME_PRESETS, this test catches it before shipping.
    for (const name of Object.keys(THEME_PRESETS)) {
      const config = THEME_PRESETS[name as keyof typeof THEME_PRESETS]
      const state = {
        theme: {
          hue: config.hue,
          mode: 'mode' in config ? config.mode : 'dark',
          preset: name,
          presetType: config.chroma === 0 ? 'neutral' : 'color',
        },
      }
      const result = await migrate(state, 0)
      expect(result.theme?.preset).toBe(name)
    }
  })
})

/**
 * Wiring contract for the singleton Redux store. These guard the module-level
 * `configureStore` assembly in store.ts: if a slice is dropped from the root
 * reducer the feature that reads it renders against `undefined` on first paint,
 * and if the listener middleware stops being prepended the cross-slice
 * selection-clear silently dies (stale ticks survive an agent switch, re-enabling
 * the "action-over-hidden-state" bug). Both are import-time regressions that no
 * slice-level test can catch.
 */
describe('store wiring (singleton assembly)', () => {
  test('exposes every feature slice on the initial state so no view paints against undefined', async () => {
    // Arrange
    const { store } = await import('./store')

    // Act
    const state = store.getState()

    // Assert — every key listed in combineReducers must be present and defined
    expect(Object.keys(state).sort()).toEqual([
      'activity',
      'agents',
      'bookmarks',
      'dashboard',
      'protect',
      'protection',
      'rendererPreferences',
      'settings',
      'skillLock',
      'skills',
      'theme',
      'ui',
      'update',
      'widgetPicker',
    ])
  })

  test('clears the skill selection when the selected agent changes (listener middleware is prepended)', async () => {
    // Arrange — tick a skill so the selection is non-empty before the context
    // switch. The singleton store keeps state across tests, so start empty.
    const { store } = await import('./store')
    store.dispatch(clearSelection())
    store.dispatch(toggleSelection(toSkillName('alpha-skill')))
    expect(store.getState().skills.selectedSkillNames).toEqual(['alpha-skill'])

    // Act — switching agents is a hard context change the cross-slice listener reacts to
    store.dispatch(selectAgent('cursor'))

    // Assert — the prepended listenerMiddleware dispatched clearSelection
    expect(store.getState().skills.selectedSkillNames).toEqual([])
  })

  test('clears the skill selection when a skills refresh fails and the list shows its error', async () => {
    // Arrange — two ticked rows before the refresh
    const { store } = await import('./store')
    store.dispatch(toggleSelection(toSkillName('alpha-skill')))
    store.dispatch(toggleSelection(toSkillName('beta-skill')))

    // Act — the refresh rejects, so SkillsList draws only the error text
    store.dispatch(fetchSkills.pending('refresh-failed'))
    store.dispatch(
      fetchSkills.rejected(new Error('disk read failed'), 'refresh-failed'),
    )

    // Assert — no tick can outlive the rows it pointed at
    expect(store.getState().skills.selectedSkillNames).toEqual([])
  })

  test('keeps the skill selection through a successful skills refresh', async () => {
    // Arrange — a failed bulk op leaves its retryable rows ticked, then
    // refreshes. The singleton store keeps state across tests, so start empty.
    const { store } = await import('./store')
    const retrySkill: Skill = {
      name: toSkillName('retry-skill'),
      description: '',
      path: toAbsolutePath('/home/user/.agents/skills/retry-skill'),
      symlinkCount: toSymlinkCount(0),
      symlinks: [],
      isSource: true,
      isOrphan: false,
    }
    store.dispatch(selectAgent(null))
    store.dispatch(fetchSkills.fulfilled([retrySkill], 'first-load'))
    store.dispatch(clearSelection())
    store.dispatch(toggleSelection(retrySkill.name))

    // Act — the refresh still finds the row the op could not remove
    store.dispatch(fetchSkills.pending('refresh-ok'))
    store.dispatch(fetchSkills.fulfilled([retrySkill], 'refresh-ok'))

    // Assert — only a failed refresh clears; the retry ticks survive
    expect(store.getState().skills.selectedSkillNames).toEqual(['retry-skill'])
  })
})

/**
 * The store's storage adapter rethrows a rejected write so the middleware can
 * retry it. That is only safe because the middleware (>= 0.5.0) still hydrates
 * when the startup migration write-back fails; on 0.4.x the same throw failed
 * hydration and the app booted on default settings with every save disabled.
 */
describe('persisted state boot (full localStorage)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  // Value: protects=deleted starter choices survive a real store restart; fails_when=hydration reseeds categories;
  // why_new=migration unit tests do not pass through the stored root merge; seam=none.
  test('keeps deleted starters absent across store restarts, even after the last category is deleted', async () => {
    // Arrange
    const bookmark = {
      name: 'audit',
      repo: 'owner/tools',
      url: 'https://example.test/pinned?rev=1',
      bookmarkedAt: '2026-11-01T00:00:00Z',
    }
    const values = new Map([
      [
        PERSIST_STORAGE_KEY,
        JSON.stringify({
          version: 5,
          state: { bookmarks: { items: [bookmark] } },
        }),
      ],
    ])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, bytes: string) => {
        values.set(key, bytes)
      },
      removeItem: (key: string) => {
        values.delete(key)
      },
    })
    vi.resetModules()
    const { store: first } = await import('./store')
    const { assignBookmarkCategory, deleteBookmarkCategory } =
      await import('./slices/bookmarkSlice')
    await vi.waitFor(() =>
      expect(first.getState().bookmarks.items).toEqual([bookmark]),
    )
    first.dispatch(
      assignBookmarkCategory({
        name: toSkillName('audit'),
        categoryId: toBookmarkCategoryId('security'),
      }),
    )

    // Act — cross a durable save and a fresh root merge after one deletion, then after deleting every starter.
    first.dispatch(deleteBookmarkCategory('security'))
    await vi.waitFor(() =>
      expect(
        JSON.parse(
          values.get(PERSIST_STORAGE_KEY)!,
        ).state.bookmarks.categories.map((c: { id: string }) => c.id),
      ).toEqual(['code-review', 'frontend-design', 'planning']),
    )
    vi.resetModules()
    const { store: second } = await import('./store')
    await vi.waitFor(() =>
      expect(second.getState().bookmarks.items).toEqual([bookmark]),
    )
    expect(
      second.getState().bookmarks.categories.map((category) => category.id),
    ).toEqual(['code-review', 'frontend-design', 'planning'])
    for (const id of ['code-review', 'frontend-design', 'planning'])
      second.dispatch(deleteBookmarkCategory(id))
    await vi.waitFor(() =>
      expect(
        JSON.parse(values.get(PERSIST_STORAGE_KEY)!).state.bookmarks.categories,
      ).toEqual([]),
    )
    vi.resetModules()
    const { store: third } = await import('./store')

    // Assert — an intentional empty collection remains empty and the original URL and timestamp survive.
    await vi.waitFor(() =>
      expect(third.getState().bookmarks.items).toEqual([bookmark]),
    )
    expect(third.getState().bookmarks.categories).toEqual([])
  })

  test('the shared warning survives dismissal and preview saves, clears on settings recovery, then reports a new failure', async () => {
    // Arrange — upgrade an actual v5 envelope with an exact source URL.
    const legacy = {
      version: 5,
      state: {
        bookmarks: {
          items: [
            {
              name: 'audit',
              repo: 'owner/tools',
              url: 'https://example.test/pinned?rev=1',
              bookmarkedAt: '2026-11-01T00:00:00Z',
            },
          ],
        },
      },
    }
    const values = new Map([[PERSIST_STORAGE_KEY, JSON.stringify(legacy)]])
    let full = false
    const setItem = vi.fn((key: string, bytes: string) => {
      if (full && key === PERSIST_STORAGE_KEY)
        throw new DOMException('full', 'QuotaExceededError')
      values.set(key, bytes)
    })
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem,
      removeItem: (key: string) => values.delete(key),
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.resetModules()
    const { toast } = await import('sonner')
    const notify = vi.spyOn(toast, 'error')
    const dismiss = vi
      .spyOn(toast, 'dismiss')
      .mockReturnValue(PERSIST_STORAGE_KEY)
    const { store } = await import('./store')
    const { assignBookmarkCategory } = await import('./slices/bookmarkSlice')
    const { setMarkdownPreviewMode } =
      await import('./slices/rendererPreferencesSlice')
    await vi.waitFor(() =>
      expect(JSON.parse(values.get(PERSIST_STORAGE_KEY)!).version).toBe(8),
    )
    const lastSaved = values.get(PERSIST_STORAGE_KEY)
    full = true

    // Act — closing a toast or persisting the preview preference must not end the shared failure series.
    store.dispatch(
      assignBookmarkCategory({
        name: toSkillName('audit'),
        categoryId: toBookmarkCategoryId('security'),
      }),
    )
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    expect(values.get(PERSIST_STORAGE_KEY)).toBe(lastSaved)
    toast.dismiss(PERSIST_STORAGE_KEY)
    dismiss.mockClear()
    const failedCalls = setItem.mock.calls.filter(
      ([key]) => key === PERSIST_STORAGE_KEY,
    ).length
    store.dispatch(setMarkdownPreviewMode('reading'))
    await vi.waitFor(() =>
      expect(
        JSON.parse(values.get(RENDERER_PREFERENCES_STORAGE_KEY) ?? '{}').state
          ?.rendererPreferences?.markdownPreviewMode,
      ).toBe('reading'),
    )
    await vi.waitFor(() =>
      expect(
        setItem.mock.calls.filter(([key]) => key === PERSIST_STORAGE_KEY)
          .length,
      ).toBeGreaterThan(failedCalls),
    )
    expect(notify).toHaveBeenCalledTimes(1)
    expect(dismiss).not.toHaveBeenCalledWith(PERSIST_STORAGE_KEY)
    full = false
    store.dispatch(setSearchQuery(toSearchQuery('audit')))
    await vi.waitFor(() =>
      expect(dismiss).toHaveBeenCalledWith(PERSIST_STORAGE_KEY),
    )
    expect(
      JSON.parse(values.get(PERSIST_STORAGE_KEY)!).state.bookmarks.items,
    ).toEqual([{ ...legacy.state.bookmarks.items[0], categoryId: 'security' }])
    full = true
    store.dispatch(
      assignBookmarkCategory({
        name: toSkillName('audit'),
        categoryId: toBookmarkCategoryId('planning'),
      }),
    )

    // Assert — a second warning arrives while the last successful classification stays on disk.
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2))
    expect(
      JSON.parse(values.get(PERSIST_STORAGE_KEY)!).state.bookmarks.items[0]
        .categoryId,
    ).toBe('security')
  })

  test('boots on the migrated theme and keeps the old saved copy when localStorage rejects the migration write-back', async () => {
    // Arrange — a pre-chroma (v0) theme on disk, and a quota that rejects every write.
    const storedV0 = JSON.stringify({
      version: 0,
      state: {
        theme: { hue: 195, mode: 'dark', preset: 'cyan', presetType: 'color' },
      },
    })
    const values = new Map<string, string>([[PERSIST_STORAGE_KEY, storedV0]])
    const setItem = vi.fn(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem,
      removeItem: (key: string) => {
        values.delete(key)
      },
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.resetModules()

    // Act
    const { store } = await import('./store')
    await vi.waitFor(() => {
      expect(store.getState().theme.preset).toBe('cyan')
    })

    // Assert — the user's migrated theme, with the v0 copy still on disk for the next launch.
    expect(store.getState().theme).toEqual({
      hue: 195,
      chroma: 0.16,
      mode: 'dark',
      modePreference: 'dark',
      preset: 'cyan',
    })
    expect(values.get(PERSIST_STORAGE_KEY)).toBe(storedV0)
    expect(setItem).toHaveBeenCalledWith(
      PERSIST_STORAGE_KEY,
      expect.any(String),
    )
  })

  test('saves the migrated settings on the next action after the preference store also finished hydrating', async () => {
    // Arrange — a v0 theme on disk; only the first settings write hits a full quota.
    const storedV0 = JSON.stringify({
      version: 0,
      state: {
        theme: { hue: 195, mode: 'dark', preset: 'cyan', presetType: 'color' },
      },
    })
    const values = new Map<string, string>([[PERSIST_STORAGE_KEY, storedV0]])
    let rejectNextSettingsWrite = true
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === PERSIST_STORAGE_KEY && rejectNextSettingsWrite) {
          rejectNextSettingsWrite = false
          throw new DOMException('quota', 'QuotaExceededError')
        }
        values.set(key, value)
      },
      removeItem: (key: string) => {
        values.delete(key)
      },
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.resetModules()
    const { store } = await import('./store')
    await vi.waitFor(() => {
      expect(store.getState().theme.preset).toBe('cyan')
      expect(store.getState().rendererPreferences.hydrated).toBe(true)
    })

    // Act — an action that leaves every persisted settings slice unchanged.
    store.dispatch(setSearchQuery(toSearchQuery('audit')))

    // Assert — the second storage instance finishing hydration must not cancel the retry.
    await vi.waitFor(() => {
      expect(JSON.parse(values.get(PERSIST_STORAGE_KEY) ?? '{}')).toEqual(
        expect.objectContaining({
          version: PERSIST_STATE_VERSION,
          state: expect.objectContaining({
            theme: {
              hue: 195,
              chroma: 0.16,
              mode: 'dark',
              modePreference: 'dark',
              preset: 'cyan',
            },
          }),
        }),
      )
    })
  })
})

/**
 * A refresh must never move a skill the user cannot see into the bulk delete
 * targets. The scan reads an unreadable lock file as "no skill has a
 * repository", which drops every repository tick at once.
 */
describe('ticked skills behind the repository filter during a refresh', () => {
  const KEEP = repositoryId('keep/repo')
  const HIDE = repositoryId('hide/repo')

  /** A source-view skill; leave `source` out for one with no recorded repository. */
  function skillFrom(name: string, source?: typeof KEEP): Skill {
    return {
      name: toSkillName(name),
      description: '',
      path: toAbsolutePath(`/home/user/.agents/skills/${name}`),
      symlinkCount: toSymlinkCount(0),
      symlinks: [],
      isSource: true,
      isOrphan: false,
      source,
    }
  }

  /** Load the two skills, tick both for delete, then hide one with the filter. */
  async function arrangeStore(mode: SourceFilterMode, ticks: SourceKey[]) {
    const { store } = await import('./store')
    const { selectSelectedVisibleNames } = await import('./selectors')
    store.dispatch(selectAgent(null))
    store.dispatch(setSearchQuery(toSearchQuery('')))
    store.dispatch(clearSelectedSources())
    store.dispatch(
      fetchSkills.fulfilled(
        [skillFrom('shown', KEEP), skillFrom('hidden', HIDE)],
        'refresh-first',
      ),
    )
    store.dispatch(clearSelection())
    store.dispatch(toggleSelection(toSkillName('shown')))
    store.dispatch(toggleSelection(toSkillName('hidden')))
    store.dispatch(setSourceFilterMode(mode))
    store.dispatch(setSelectedSources(ticks))
    expect(selectSelectedVisibleNames(store.getState())).toEqual(['shown'])
    return store
  }

  test.each<{ mode: SourceFilterMode; ticks: SourceKey[] }>([
    { mode: 'include', ticks: [KEEP] },
    { mode: 'exclude', ticks: [HIDE] },
  ])(
    'an unreadable lock file does not add the hidden skill to the delete targets, in $mode',
    async ({ mode, ticks }) => {
      // Arrange
      const store = await arrangeStore(mode, ticks)

      // Act
      store.dispatch(
        fetchSkills.fulfilled(
          [skillFrom('shown'), skillFrom('hidden')],
          'refresh-without-lock',
        ),
      )

      // Assert — the filter is gone, the tick on the visible row stays
      expect(store.getState().ui.selectedSources).toEqual([])
      expect(store.getState().skills.selectedSkillNames).toEqual(['shown'])
    },
  )

  test('a hidden skill that comes back under another repository loses its tick', async () => {
    // Arrange
    const store = await arrangeStore('exclude', [HIDE])

    // Act — hide/repo still backs another skill, so its tick survives
    store.dispatch(
      fetchSkills.fulfilled(
        [
          skillFrom('shown', KEEP),
          skillFrom('hidden', KEEP),
          skillFrom('other', HIDE),
        ],
        'refresh-moved',
      ),
    )

    // Assert
    expect(store.getState().ui.selectedSources).toEqual([HIDE])
    expect(store.getState().skills.selectedSkillNames).toEqual(['shown'])
  })

  test('a hidden skill that leaves the excluded repository during a search loses its tick', async () => {
    // Arrange — the search text hides the ticked skill as well
    const store = await arrangeStore('exclude', [HIDE])
    store.dispatch(setSearchQuery(toSearchQuery('shown')))

    // Act
    store.dispatch(
      fetchSkills.fulfilled(
        [
          skillFrom('shown', KEEP),
          skillFrom('hidden', KEEP),
          skillFrom('other', HIDE),
        ],
        'refresh-moved-during-search',
      ),
    )
    store.dispatch(setSearchQuery(toSearchQuery('')))

    // Assert — clearing the search brings the row back without its tick
    expect(store.getState().skills.selectedSkillNames).toEqual(['shown'])
  })

  test('a hidden skill that changes repository while orphans are shown loses its tick', async () => {
    // Arrange — the orphan view pauses the repository filter
    const store = await arrangeStore('exclude', [HIDE])
    store.dispatch(setSkillTypeFilter('orphan'))

    // Act
    store.dispatch(
      fetchSkills.fulfilled(
        [
          skillFrom('shown', KEEP),
          skillFrom('hidden', KEEP),
          skillFrom('other', HIDE),
        ],
        'refresh-moved-in-orphan-view',
      ),
    )
    store.dispatch(setSkillTypeFilter('all'))

    // Assert — leaving the orphan view brings the row back without its tick
    expect(store.getState().skills.selectedSkillNames).toEqual(['shown'])
  })

  test('a tick does not move to another folder that takes over the skill name', async () => {
    // Arrange
    const store = await arrangeStore('include', [KEEP])

    // Act — the ticked folder is gone and a hidden one now shows under its name
    store.dispatch(
      fetchSkills.fulfilled(
        [
          {
            ...skillFrom('shown', HIDE),
            path: toAbsolutePath('/home/user/.agents/skills/other-folder'),
          },
        ],
        'refresh-renamed',
      ),
    )

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([])
  })

  test.each<{
    result: string
    mode: SourceFilterMode
    ticks: SourceKey[]
    refreshed: Skill[]
    isOpen: boolean
  }>([
    {
      result: 'closes when its skill moves to the excluded repository',
      mode: 'exclude',
      ticks: [HIDE],
      refreshed: [skillFrom('shown', HIDE), skillFrom('hidden', HIDE)],
      isOpen: false,
    },
    {
      result: 'closes when the only included repository it names is gone',
      mode: 'include',
      ticks: [KEEP],
      refreshed: [skillFrom('shown', HIDE), skillFrom('hidden', HIDE)],
      isOpen: false,
    },
    {
      result: 'stays open when the refresh changes nothing',
      mode: 'exclude',
      ticks: [HIDE],
      refreshed: [skillFrom('shown', KEEP), skillFrom('hidden', HIDE)],
      isOpen: true,
    },
  ])(
    'an open Delete dialog $result',
    async ({ mode, ticks, refreshed, isOpen }) => {
      // Arrange
      const store = await arrangeStore(mode, ticks)
      store.dispatch(
        setBulkConfirm({
          kind: 'delete',
          origin: 'selection',
          skillNames: [toSkillName('shown')],
          agentId: null,
          agentName: null,
          sourceSummary: null,
          deleteTargets: [],
          orphanRecords: [],
          staleDeleteErrors: [],
          orphanErrors: [],
          protectedErrors: [],
          protectedPaths: [],
        }),
      )

      // Act
      store.dispatch(fetchSkills.fulfilled(refreshed, 'refresh-under-dialog'))

      // Assert
      expect(store.getState().ui.bulkConfirm !== null).toBe(isOpen)
    },
  )

  test('a tick never moves to a repository whose name differs only in case', async () => {
    // Arrange — on some Git hosts these are two repositories
    const store = await arrangeStore('include', [KEEP])

    // Act — keep/repo is gone, and Keep/Repo was never ticked
    store.dispatch(
      fetchSkills.fulfilled(
        [
          skillFrom('shown', repositoryId('Keep/Repo')),
          skillFrom('hidden', HIDE),
        ],
        'refresh-other-case',
      ),
    )

    // Assert — the filter ends, and the hidden skill comes back without its tick
    expect(store.getState().ui.selectedSources).toEqual([])
    expect(store.getState().skills.selectedSkillNames).toEqual(['shown'])
  })

  test('a refresh that changes no repository keeps every tick', async () => {
    // Arrange
    const store = await arrangeStore('exclude', [HIDE])

    // Act
    store.dispatch(
      fetchSkills.fulfilled(
        [skillFrom('shown', KEEP), skillFrom('hidden', HIDE)],
        'refresh-same',
      ),
    )

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([
      'shown',
      'hidden',
    ])
  })
})

/**
 * A tick means "delete what I saw on this row". Delete, Unlink and orphan
 * cleanup read the row again after a refresh, so a row that now stands for
 * another folder or link must lose its tick before the user presses the button.
 */
describe('ticked skills whose folder or link was replaced before a refresh', () => {
  const directoryIdentity: FilesystemEntryIdentity = {
    kind: 'directory',
    dev: 1,
    ino: 100,
    size: toFileSizeBytes(96),
    ctimeMs: toUnixTimestampMs(1),
    mtimeMs: toUnixTimestampMs(1),
  }

  /** The Cursor link of the `task` skill. */
  function cursorLink(patch: Partial<SymlinkInfo> = {}): SymlinkInfo {
    return {
      agentId: 'cursor',
      agentName: 'Cursor',
      status: 'valid',
      linkPath: toAbsolutePath('/home/user/.cursor/skills/task'),
      targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
      isLocal: false,
      ...patch,
    }
  }

  /** The `task` source skill, linked into Cursor. */
  function taskSkill(patch: Partial<Skill> = {}): Skill {
    return {
      name: toSkillName('task'),
      description: '',
      path: toAbsolutePath('/home/user/.agents/skills/task'),
      filesystemIdentity: directoryIdentity,
      symlinkCount: toSymlinkCount(1),
      symlinks: [cursorLink()],
      isSource: true,
      isOrphan: false,
      ...patch,
    }
  }

  /** Tick `task` in the given view, then refresh to the given row. */
  async function tickThenRefresh(
    selectedAgentId: AgentId | null,
    ticked: Skill,
    refreshed: Skill,
  ): Promise<SkillName[]> {
    const { store } = await import('./store')
    store.dispatch(selectAgent(selectedAgentId))
    store.dispatch(setSearchQuery(toSearchQuery('')))
    store.dispatch(clearSelectedSources())
    store.dispatch(fetchSkills.fulfilled([ticked], 'before-replace'))
    store.dispatch(clearSelection())
    store.dispatch(toggleSelection(ticked.name))
    store.dispatch(fetchSkills.fulfilled([refreshed], 'after-replace'))
    return store.getState().skills.selectedSkillNames
  }

  test('a new folder at the same path does not inherit the delete tick', async () => {
    // Act
    const ticks = await tickThenRefresh(
      null,
      taskSkill(),
      taskSkill({ filesystemIdentity: { ...directoryIdentity, ino: 200 } }),
    )

    // Assert
    expect(ticks).toEqual([])
  })

  test('the same folder keeps its delete tick after a file inside it changed', async () => {
    // Act
    const ticks = await tickThenRefresh(
      null,
      taskSkill(),
      taskSkill({
        filesystemIdentity: {
          ...directoryIdentity,
          ctimeMs: toUnixTimestampMs(9),
          mtimeMs: toUnixTimestampMs(9),
        },
      }),
    )

    // Assert
    expect(ticks).toEqual(['task'])
  })

  test('an agent link that now points elsewhere does not inherit the unlink tick', async () => {
    // Act
    const ticks = await tickThenRefresh(
      'cursor',
      taskSkill(),
      taskSkill({
        symlinks: [
          cursorLink({ targetPath: toAbsolutePath('/home/user/work/task') }),
        ],
      }),
    )

    // Assert
    expect(ticks).toEqual([])
  })

  test('a source skill keeps its delete tick when another agent gets a link to it', async () => {
    // Act
    const ticks = await tickThenRefresh(
      null,
      taskSkill(),
      taskSkill({
        symlinks: [
          cursorLink(),
          cursorLink({
            agentId: 'claude-code',
            agentName: 'Claude Code',
            linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
          }),
        ],
      }),
    )

    // Assert
    expect(ticks).toEqual(['task'])
  })

  const brokenCursorLink = cursorLink({ status: 'broken' })
  const brokenClaudeLink = cursorLink({
    status: 'broken',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
  })
  const orphanRow = {
    path: brokenCursorLink.linkPath,
    filesystemIdentity: undefined,
    symlinkCount: toSymlinkCount(0),
    isSource: false,
    isOrphan: true,
  }

  test('an orphan with one more broken link loses its cleanup tick', async () => {
    // Act
    const ticks = await tickThenRefresh(
      null,
      taskSkill({ ...orphanRow, symlinks: [brokenCursorLink] }),
      taskSkill({
        ...orphanRow,
        symlinks: [brokenCursorLink, brokenClaudeLink],
      }),
    )

    // Assert
    expect(ticks).toEqual([])
  })

  // protects=a tick means the link the user saw, also when only the source folder has it; fails_when=another dead link that took its place inherits the tick; no_claim=the check of the main process, its own tests cover that
  test('an orphan whose source link leads somewhere else by now loses its cleanup tick', async () => {
    // Arrange
    const linkPath = toAbsolutePath('/home/user/.agents/skills/task')
    const reviewed = taskSkill({
      ...orphanRow,
      path: linkPath,
      symlinks: [],
      brokenSourceLink: {
        linkPath,
        targetPath: toAbsolutePath('/home/user/dev/task'),
      },
    })
    const replaced = {
      ...reviewed,
      brokenSourceLink: {
        linkPath,
        targetPath: toAbsolutePath('/home/user/dev/other'),
      },
    }

    // Act
    const afterReplace = await tickThenRefresh(null, reviewed, replaced)
    const afterPlainRefresh = await tickThenRefresh(null, reviewed, reviewed)

    // Assert
    expect(afterReplace).toEqual([])
    expect(afterPlainRefresh).toEqual(['task'])
  })

  test('an orphan keeps its cleanup tick for a retry after one of its links is gone', async () => {
    // Act
    const ticks = await tickThenRefresh(
      null,
      taskSkill({
        ...orphanRow,
        symlinks: [brokenCursorLink, brokenClaudeLink],
      }),
      taskSkill({
        ...orphanRow,
        path: brokenClaudeLink.linkPath,
        symlinks: [brokenClaudeLink],
      }),
    )

    // Assert
    expect(ticks).toEqual(['task'])
  })
})
