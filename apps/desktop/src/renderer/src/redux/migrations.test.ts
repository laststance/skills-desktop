import { describe, expect, test } from 'vitest'

import { WIDGET_REGISTRY } from '@/renderer/src/components/dashboard/widgets/registry'
import { COLOR_PRESET_CHROMA, PERSIST_STATE_VERSION } from '@/shared/constants'

import {
  migrateState,
  type MigratableState,
  V4_WIDGET_MIN_SIZES,
} from './migrations'
import type { ThemeState } from './slices/themeSlice'

/**
 * Legacy v0 theme payloads may carry `presetType` and omit `chroma`; the
 * reducer's `ThemeState` has the post-migration shape. Tests reach into
 * the migration with v0-shaped objects via this cast so we can exercise
 * the `presetType` fallback without satisfying the v1 type contract.
 */
type LegacyTheme = ThemeState & {
  presetType?: 'color' | 'neutral'
}

/**
 * Regression tests for the persisted-state migration chain. Two concerns:
 *  1. v0 → v1 correctness: legacy payloads must produce a valid v1 shape,
 *     including deriving chroma from THEME_PRESETS when the preset name is
 *     a known entry (even if presetType is missing/garbled).
 *  2. Drift guard: if `PERSIST_STATE_VERSION` is bumped without adding a
 *     matching migration branch, `migrateState` must throw for every
 *     version in the gap. Without this guard, users on older storage would
 *     silently skip migration and land with a stale shape the reducers
 *     don't understand.
 *
 * @vitest-environment happy-dom
 */

/**
 * A theme slice already on the current schema — used by the v4 → v5 tests to
 * prove the protect migration never touches its neighbours.
 * @returns Current-schema ThemeState fixture
 * @example makeCurrentTheme() // => { hue: 195, chroma: ..., mode: 'dark', ... }
 */
function makeCurrentTheme() {
  return {
    hue: 195,
    chroma: COLOR_PRESET_CHROMA,
    mode: 'dark' as const,
    modePreference: 'dark' as const,
    preset: 'cyan' as const,
  }
}

describe('migrateState — v0 → v1 correctness', () => {
  test('keeps a known preset in full color when the legacy presetType is missing', () => {
    // Arrange — tampered v0 payload: valid preset but no presetType. Pre-fix
    // this landed as { preset: 'cyan', chroma: 0 } — grayscale cyan. Post-fix
    // the preset config wins.
    const state = {
      theme: {
        hue: 195,
        mode: 'dark' as const,
        preset: 'cyan',
      } as unknown as LegacyTheme,
    }

    // Act
    const result = migrateState(state, 0)

    // Assert
    expect(result.theme).toBeDefined()
    expect(result.theme.preset).toBe('cyan')
    expect(result.theme.chroma).toBe(0.16)
    expect(result.theme.hue).toBe(195)
  })

  test('rescues an unknown preset name to neutral-dark while honoring its legacy color presetType', () => {
    // Arrange
    const state = {
      theme: {
        hue: 42,
        mode: 'light' as const,
        preset: 'mono-dark',
        presetType: 'color',
      } as unknown as LegacyTheme,
    }

    // Act
    const result = migrateState(state, 0)

    // Assert
    expect(result.theme).toBeDefined()
    expect(result.theme.preset).toBe('neutral-dark')
    // unknown preset ⇒ THEME_PRESETS['neutral-dark'].chroma === 0, so
    // the `||` short-circuits to the presetType branch (0.16 for color).
    expect(result.theme.chroma).toBe(0.16)
  })

  test('drops a malformed theme slot so reducer defaults take over', () => {
    // Arrange
    const state = { theme: null as unknown as LegacyTheme }

    // Act
    const result = migrateState(state, 0)

    // Assert
    expect(result.theme).toBeUndefined()
  })

  test('leaves an already-current theme untouched when the stored version is up to date', () => {
    // Arrange
    const state = {
      theme: {
        hue: 300,
        chroma: COLOR_PRESET_CHROMA,
        mode: 'dark' as const,
        modePreference: 'dark' as const,
        preset: 'violet' as const,
      },
    }
    const before = { ...state.theme }

    // Act
    const result = migrateState(state, PERSIST_STATE_VERSION)

    // Assert
    expect(result.theme).toEqual(before)
  })
})

describe('migrateState — v2 → v3 theme modePreference seeding', () => {
  test('seeds modePreference from dark mode and keeps mode intact', () => {
    // Arrange
    const state = {
      theme: {
        hue: 195,
        chroma: COLOR_PRESET_CHROMA,
        mode: 'dark' as const,
        preset: 'cyan' as const,
      } as unknown as ThemeState,
    }

    // Act
    const result = migrateState(state, 2)

    // Assert
    expect(result.theme.mode).toBe('dark')
    expect(result.theme.modePreference).toBe('dark')
    expect(result.theme.preset).toBe('cyan')
    expect(result.theme.hue).toBe(195)
  })

  test('seeds modePreference from light mode and keeps mode intact', () => {
    // Arrange
    const state = {
      theme: {
        hue: 0,
        chroma: 0,
        mode: 'light' as const,
        preset: 'neutral-light' as const,
      } as unknown as ThemeState,
    }

    // Act
    const result = migrateState(state, 2)

    // Assert
    expect(result.theme.mode).toBe('light')
    expect(result.theme.modePreference).toBe('light')
    expect(result.theme.preset).toBe('neutral-light')
  })

  test('drops a null theme so reducer defaults take over', () => {
    // Arrange — tampered storage with theme set to null.
    const state = { theme: null as unknown as ThemeState }

    // Act
    const result = migrateState(state, 2)

    // Assert
    expect(result.theme).toBeUndefined()
  })

  test('falls back both mode and modePreference to dark when mode is invalid', () => {
    // Arrange — a tampered payload with an out-of-band mode value should not
    // produce a desynced (mode='dark', modePreference='light') state. Both
    // fields normalize to the same safe default.
    const state = {
      theme: {
        hue: 195,
        chroma: COLOR_PRESET_CHROMA,
        mode: 'twilight' as unknown as 'dark',
        preset: 'cyan' as const,
      } as unknown as ThemeState,
    }

    // Act
    const result = migrateState(state, 2)

    // Assert
    expect(result.theme.mode).toBe('dark')
    expect(result.theme.modePreference).toBe('dark')
  })

  test('does not introduce system preference for legacy users', () => {
    // Arrange — the whole point of the migration's defensive seeding is to
    // never surprise an existing user with auto-OS-tracking behavior they
    // never opted into.
    const state = {
      theme: {
        hue: 0,
        chroma: 0,
        mode: 'dark' as const,
        preset: 'neutral-dark' as const,
      } as unknown as ThemeState,
    }

    // Act
    const result = migrateState(state, 2)

    // Assert
    expect(result.theme.modePreference).not.toBe('system')
  })

  test('chains v0 → v1 → v2 → v3 in one call, producing a v3 shape', () => {
    // Arrange — a fully legacy v0 payload (presetType discriminator, no
    // chroma, no modePreference) should land on the current schema after
    // a single migrateState() invocation. Catches regressions where the
    // chain breaks at an intermediate version.
    const state = {
      theme: {
        hue: 195,
        mode: 'dark' as const,
        preset: 'cyan',
        presetType: 'color',
      } as unknown as LegacyTheme,
    }

    // Act
    const result = migrateState(state, 0)

    // Assert
    expect(result.theme.preset).toBe('cyan')
    expect(result.theme.chroma).toBe(0.16)
    expect(result.theme.mode).toBe('dark')
    expect(result.theme.modePreference).toBe('dark')
  })
})

describe('migrateState — v3 → v4 dashboard health min-size clamp', () => {
  /**
   * Build a minimal `dashboard` envelope so each test declares only the widget
   * it exercises instead of restating the dashboard boilerplate.
   */
  type WidgetFixture = {
    id: string
    type: string
    x: number
    y: number
    w: number
    h: number
  }
  function makeDashboardState(
    pages: Array<{ id?: string; name?: string; widgets: WidgetFixture[] }>,
  ) {
    const normalized = pages.map((p, i) => ({
      id: p.id ?? `page-${i + 1}`,
      name: p.name ?? 'Home',
      widgets: p.widgets,
    }))
    return {
      dashboard: {
        pages: normalized,
        currentPageId: normalized[0].id,
        isEditMode: false,
        initialized: true,
      },
    }
  }

  /**
   * The Symlink Health widget's "Scan issues" action row clipped against the
   * card's bottom edge at the old h: 2. The fix grew
   * `WIDGET_REGISTRY['health'].minSize.h` to 3; this migration rewrites layouts
   * persisted on the old floor so react-grid-layout doesn't re-clamp (and shove
   * neighbors) on first render.
   */
  test('grows an undersized Symlink Health widget up to its new height floor', () => {
    // Arrange
    const state = makeDashboardState([
      { widgets: [{ id: 'w1', type: 'health', x: 3, y: 3, w: 3, h: 2 }] },
    ])

    // Act
    migrateState(state, 3)

    // Assert
    expect(state.dashboard.pages[0].widgets[0].h).toBe(3)
    expect(state.dashboard.pages[0].widgets[0].w).toBe(3)
  })

  test('grows an undersized Symlink Health widget up to its width floor', () => {
    // Arrange — a layout narrower than the floor, already tall enough, so only
    // the width branch of the clamp can change it.
    const state = makeDashboardState([
      { widgets: [{ id: 'w1', type: 'health', x: 0, y: 0, w: 1, h: 5 }] },
    ])

    // Act
    migrateState(state, 3)

    // Assert
    expect(state.dashboard.pages[0].widgets[0].w).toBe(2)
    expect(state.dashboard.pages[0].widgets[0].h).toBe(5)
  })

  test('leaves a Symlink Health widget already at the height floor unchanged', () => {
    // Arrange
    const state = makeDashboardState([
      { widgets: [{ id: 'w1', type: 'health', x: 3, y: 3, w: 3, h: 3 }] },
    ])

    // Act
    migrateState(state, 3)

    // Assert
    expect(state.dashboard.pages[0].widgets[0].h).toBe(3)
  })

  test('does not shrink a Symlink Health widget taller than the floor (clamp is upward-only)', () => {
    // Arrange
    const state = makeDashboardState([
      { widgets: [{ id: 'w1', type: 'health', x: 3, y: 3, w: 3, h: 4 }] },
    ])

    // Act
    migrateState(state, 3)

    // Assert
    expect(state.dashboard.pages[0].widgets[0].h).toBe(4)
  })

  test('leaves widgets outside the v4 floor map untouched (e.g., stats)', () => {
    // Arrange — stats shares health's old { w: 3, h: 2 } footprint but is absent
    // from V4_WIDGET_MIN_SIZES, so the v3 → v4 clamp must leave it alone.
    const state = makeDashboardState([
      { widgets: [{ id: 'w1', type: 'stats', x: 0, y: 3, w: 3, h: 2 }] },
    ])

    // Act
    migrateState(state, 3)

    // Assert
    expect(state.dashboard.pages[0].widgets[0].h).toBe(2)
    expect(state.dashboard.pages[0].widgets[0].w).toBe(3)
  })

  test('does not throw when the dashboard slice is missing', () => {
    // Arrange
    const state = {
      theme: {
        hue: 0,
        chroma: 0,
        mode: 'dark' as const,
        modePreference: 'dark' as const,
        preset: 'neutral-dark' as const,
      },
    }

    // Act & Assert
    expect(() => migrateState(state, 3)).not.toThrow()
  })

  test('does not throw when the dashboard slice is malformed', () => {
    // Arrange
    const state = {
      dashboard: 'not-an-object' as unknown,
    }

    // Act & Assert
    expect(() => migrateState(state, 3)).not.toThrow()
  })

  test('does not throw when the dashboard has no pages array', () => {
    // Arrange
    const state = { dashboard: {} as unknown }

    // Act & Assert
    expect(() => migrateState(state, 3)).not.toThrow()
  })

  test('skips a null page entry and still clamps the surviving page (no total-wipe)', () => {
    // Arrange — a null entry inside dashboard.pages used to crash on the next
    // dereference. When migrate() throws, the storage middleware calls
    // removeItem(key) and the user loses every persisted slice. The guard
    // skips the bad entry and migrates the rest.
    const state = {
      dashboard: {
        pages: [
          null,
          {
            id: 'page-2',
            name: 'Home',
            widgets: [{ id: 'w1', type: 'health', x: 0, y: 0, w: 6, h: 2 }],
          },
        ],
      } as unknown,
    }

    // Act
    expect(() => migrateState(state, 3)).not.toThrow()

    // Assert
    const dashboard = state.dashboard as {
      pages: Array<{ widgets: Array<{ h: number }> } | null>
    }
    expect(dashboard.pages[1]?.widgets[0].h).toBe(3)
  })

  test('skips a null widget entry and still clamps the surviving widget (no total-wipe)', () => {
    // Arrange
    const state = {
      dashboard: {
        pages: [
          {
            id: 'page-1',
            name: 'Home',
            widgets: [
              null,
              { id: 'w1', type: 'health', x: 0, y: 0, w: 6, h: 2 },
            ],
          },
        ],
      } as unknown,
    }

    // Act
    expect(() => migrateState(state, 3)).not.toThrow()

    // Assert
    const dashboard = state.dashboard as {
      pages: Array<{ widgets: Array<{ h: number } | null> }>
    }
    expect(dashboard.pages[0].widgets[1]?.h).toBe(3)
  })

  test('clamps every undersized widget across multiple pages while leaving others alone', () => {
    // Arrange
    const state = makeDashboardState([
      {
        widgets: [
          { id: 'w1', type: 'health', x: 0, y: 0, w: 6, h: 2 },
          { id: 'w2', type: 'stats', x: 0, y: 2, w: 3, h: 2 },
        ],
      },
      {
        name: 'Tools',
        widgets: [{ id: 'w3', type: 'health', x: 0, y: 0, w: 3, h: 2 }],
      },
    ])

    // Act
    migrateState(state, 3)

    // Assert
    expect(state.dashboard.pages[0].widgets[0].h).toBe(3)
    expect(state.dashboard.pages[0].widgets[1].h).toBe(2) // stats untouched
    expect(state.dashboard.pages[1].widgets[0].h).toBe(3)
    // Symlink Health w: 3 is above the minimum of 2 — stays at 3.
    expect(state.dashboard.pages[1].widgets[0].w).toBe(3)
  })

  test('skips a page whose widgets field is not an array and still clamps the surviving page (no total-wipe)', () => {
    // Arrange — a valid page object whose `widgets` was persisted as a non-array
    // (corrupted storage). Iterating it as an array would crash, throwing the
    // migration and triggering the storage middleware's removeItem() total-wipe.
    // The guard must skip it and migrate the well-formed page that follows.
    const state = {
      dashboard: {
        pages: [
          { id: 'page-1', name: 'Home', widgets: 'not-an-array' },
          {
            id: 'page-2',
            name: 'Tools',
            widgets: [{ id: 'w1', type: 'health', x: 0, y: 0, w: 6, h: 2 }],
          },
        ],
      } as unknown,
    }

    // Act
    expect(() => migrateState(state, 3)).not.toThrow()

    // Assert
    const dashboard = state.dashboard as {
      pages: Array<{ widgets: unknown }>
    }
    expect(dashboard.pages[0].widgets).toBe('not-an-array')
    expect((dashboard.pages[1].widgets as Array<{ h: number }>)[0].h).toBe(3)
  })

  test('skips a widget that has no type field and still clamps a typed sibling', () => {
    // Arrange — a non-null widget object missing its `type` (corrupted entry).
    // It has no per-type floor to apply, so the migration must `continue` past
    // it without mutating it, while the typed Symlink Health sibling on the same
    // page is still clamped up to its height floor.
    const state = {
      dashboard: {
        pages: [
          {
            id: 'page-1',
            name: 'Home',
            widgets: [
              { id: 'w1', x: 0, y: 0, w: 2, h: 2 },
              { id: 'w2', type: 'health', x: 0, y: 0, w: 6, h: 2 },
            ],
          },
        ],
      } as unknown,
    }

    // Act
    expect(() => migrateState(state, 3)).not.toThrow()

    // Assert
    const dashboard = state.dashboard as {
      pages: Array<{ widgets: Array<{ h: number }> }>
    }
    expect(dashboard.pages[0].widgets[0].h).toBe(2) // type-less widget untouched
    expect(dashboard.pages[0].widgets[1].h).toBe(3) // typed sibling clamped
  })

  test('clamps the Symlink Health widget when migrating across the full v1 → v4 chain', () => {
    // Arrange — guards that `case 3` is actually wired into the switch: a layout
    // persisted way back at v1 must still pick up the v4 health floor in a
    // single migrateState() call (v1 → v2 changes nothing, v2 → v3 is
    // theme-only, v3 → v4 clamps it).
    const state = makeDashboardState([
      { widgets: [{ id: 'w1', type: 'health', x: 3, y: 3, w: 3, h: 2 }] },
    ])

    // Act
    migrateState(state, 1)

    // Assert
    expect(state.dashboard.pages[0].widgets[0].h).toBe(3)
  })
})

describe('V4_WIDGET_MIN_SIZES drift guard', () => {
  // `V4_WIDGET_MIN_SIZES` must stay in sync with `WIDGET_REGISTRY[*].minSize`.
  // If someone changes the health widget's runtime min again without updating
  // this map AND shipping a migration, persisted layouts on the prior floor
  // silently violate the registry constraint after upgrade, and neighbors get
  // shoved by the runtime clamp. One-way by design: it checks only the widgets
  // in this map. A bump of any other widget needs its own floor and migration,
  // not a wider v4 map.
  test('stays in sync with the live registry so persisted v4 layouts never violate runtime minimums', () => {
    // Act & Assert — every frozen v4 floor entry must still match the
    // registry's current minSize; a desync fails here before users see
    // neighbors shoved by the runtime clamp.
    for (const [type, min] of Object.entries(V4_WIDGET_MIN_SIZES)) {
      const registryEntry =
        WIDGET_REGISTRY[type as keyof typeof WIDGET_REGISTRY]
      expect(
        registryEntry,
        `V4_WIDGET_MIN_SIZES has '${type}' but WIDGET_REGISTRY does not`,
      ).toBeDefined()
      expect(
        registryEntry.minSize,
        `WIDGET_REGISTRY['${type}'].minSize is missing — bump migrations or registry`,
      ).toEqual(min)
    }
  })
})

describe('migrateState — v4 → v5 protect lock records', () => {
  /**
   * v4 persisted bare skill names, so renaming a skill stranded its lock on a
   * name nothing resolves to and the renamed row came back unlocked — one
   * unconfirmed bulk delete away from being gone. v5 stores records that also
   * carry the directory inode. The migration cannot invent one (`lstat` output
   * was never persisted), so it only wraps the names and `protectSlice`
   * backfills identities on the first scan.
   */
  test('carries every v4 lock forward so nothing is unlocked by the upgrade', () => {
    // Arrange
    const state = { protect: { items: ['task', 'browse'] } }

    // Act
    migrateState(state, 4)

    // Assert
    expect(state.protect).toEqual({
      items: [{ name: 'task' }, { name: 'browse' }],
    })
  })

  test('leaves an install that never locked anything alone', () => {
    // Arrange
    const state = { theme: makeCurrentTheme() }

    // Act & Assert
    expect(() => migrateState(state, 4)).not.toThrow()
    expect(state.theme).toEqual(makeCurrentTheme())
  })

  test('drops a malformed protect slice instead of wiping the whole persisted store', () => {
    // Arrange — a throwing migrate() makes the storage middleware removeItem
    // the entire key, costing the user their theme, bookmarks and dashboard.
    const state = {
      protect: { items: 'not-a-list' },
      theme: makeCurrentTheme(),
    }

    // Act
    expect(() => migrateState(state, 4)).not.toThrow()

    // Assert — only the unreadable slice is gone; everything else survives.
    expect(state.protect).toBeUndefined()
    expect(state.theme).toEqual(makeCurrentTheme())
  })

  test('drops a non-object protect slot rather than wrapping garbage into a lock', () => {
    // Arrange
    const state = { protect: null }

    // Act
    expect(() => migrateState(state, 4)).not.toThrow()

    // Assert
    expect(state.protect).toBeUndefined()
  })

  test('skips lock entries that are not names, since they could never match a skill', () => {
    // Arrange — half-written or tampered storage.
    const state = { protect: { items: ['task', 42, null, { name: 'browse' }] } }

    // Act
    migrateState(state, 4)

    // Assert
    expect(state.protect).toEqual({ items: [{ name: 'task' }] })
  })
})

describe('v5 saved bookmark upgrades', () => {
  const items = [
    {
      name: 'first',
      repo: 'owner/repo',
      url: 'https://example.test/a?q=1',
      bookmarkedAt: '2026-01-01',
    },
    {
      name: 'local',
      repo: '',
      url: 'https://github.com/',
      bookmarkedAt: '2026-01-02',
    },
  ]

  test('keeps every saved source and its order while adding editable starter categories', () => {
    // Arrange
    const profile = { bookmarks: { items }, unrelated: { enabled: true } }

    // Act
    const result = migrateState(profile, 5)

    // Assert
    expect(result).toEqual({
      bookmarks: {
        items,
        categories: [
          { id: 'code-review', name: 'Code Review', color: 'blue' },
          { id: 'frontend-design', name: 'Frontend Design', color: 'rose' },
          { id: 'planning', name: 'Planning', color: 'teal' },
          { id: 'security', name: 'Security', color: 'violet' },
        ],
      },
      unrelated: { enabled: true },
    })
  })

  test.each([
    { categories: [] },
    {
      categories: [{ id: 'security', name: 'Safety', color: 'retired-purple' }],
    },
  ])(
    'does not replenish categories the owner removed on repeat migration',
    ({ categories }) => {
      // Arrange
      const profile = { bookmarks: { items, categories }, untouched: 42 }

      // Act
      migrateState(profile, 5)
      migrateState(profile, 5)

      // Assert
      expect(profile.bookmarks.categories).toEqual(categories)
      expect(profile.untouched).toBe(42)
    },
  )

  test('a missing legacy bookmark slice leaves the other settings available for hydration', () => {
    // Arrange
    const profile: MigratableState & { untouched: number } = { untouched: 42 }

    // Act
    migrateState(profile, 5)

    // Assert
    expect(profile).toEqual({ untouched: 42 })
  })
})

describe('migrateState — v6 → v7 Marketplace removal', () => {
  /**
   * Build a persisted dashboard page the way v6 stored it.
   * @param id - Page id.
   * @param types - Widget types on the page, in saved order.
   * @example makePage('p_overview', ['stats', 'trending'])
   */
  function makePage(id: string, types: string[]) {
    return {
      id,
      name: id,
      widgets: types.map((type, index) => ({
        id: `${id}_${type}`,
        type,
        x: 0,
        y: index * 3,
        w: 6,
        h: 3,
      })),
    }
  }

  test('removes the Discovery page and opens the first remaining page in its place', () => {
    // Arrange
    const state = {
      dashboard: {
        pages: [
          makePage('p_overview', ['stats', 'health']),
          makePage('p_discovery', ['trending', 'whats-new']),
          makePage('p_personal', ['bookmarks']),
        ],
        currentPageId: 'p_discovery',
      },
    }

    // Act
    migrateState(state, 6)

    // Assert
    expect(state.dashboard).toEqual({
      pages: [
        makePage('p_overview', ['stats', 'health']),
        makePage('p_personal', ['bookmarks']),
      ],
      currentPageId: 'p_overview',
    })
  })

  test('changes nothing on a second run, as after a downgrade to v0.37.0 and back', () => {
    // Arrange
    const state = {
      dashboard: {
        pages: [
          makePage('p_discovery', ['trending']),
          makePage('p_custom', ['stats', 'whats-new']),
        ],
        currentPageId: 'p_discovery',
      },
      bookmarks: {
        items: [
          {
            name: 'task',
            repo: 'vercel-labs/skills',
            url: 'https://skills.sh/task',
          },
        ],
      },
    }
    migrateState(state, 6)

    // Act
    migrateState(state, 6)

    // Assert
    expect(state).toEqual({
      dashboard: {
        pages: [makePage('p_custom', ['stats'])],
        currentPageId: 'p_custom',
      },
      bookmarks: {
        items: [
          {
            name: 'task',
            repo: 'vercel-labs/skills',
            url: 'https://github.com/vercel-labs/skills',
          },
        ],
      },
    })
  })

  test('keeps the other widgets of a custom page exactly where the user put them', () => {
    // Arrange
    const state = {
      dashboard: {
        pages: [makePage('p_custom', ['stats', 'trending', 'coverage'])],
        currentPageId: 'p_custom',
      },
    }

    // Act
    migrateState(state, 6)

    // Assert
    expect(state.dashboard).toEqual({
      pages: [
        {
          id: 'p_custom',
          name: 'p_custom',
          widgets: [
            { id: 'p_custom_stats', type: 'stats', x: 0, y: 0, w: 6, h: 3 },
            {
              id: 'p_custom_coverage',
              type: 'coverage',
              x: 0,
              y: 6,
              w: 6,
              h: 3,
            },
          ],
        },
      ],
      currentPageId: 'p_custom',
    })
  })

  test('keeps a page the user left empty and stays on the page the user had open', () => {
    // Arrange
    const state = {
      dashboard: {
        pages: [
          makePage('p_empty', []),
          makePage('p_discovery', ['trending']),
          makePage('p_overview', ['stats']),
        ],
        currentPageId: 'p_overview',
      },
    }

    // Act
    migrateState(state, 6)

    // Assert
    expect(state.dashboard).toEqual({
      pages: [makePage('p_empty', []), makePage('p_overview', ['stats'])],
      currentPageId: 'p_overview',
    })
  })

  test('leaves one empty page when every page held only removed widgets', () => {
    // Arrange
    const state = {
      dashboard: {
        pages: [
          makePage('p_first', ['trending']),
          makePage('p_second', ['whats-new']),
        ],
        currentPageId: 'p_second',
      },
    }

    // Act
    migrateState(state, 6)

    // Assert
    expect(state.dashboard).toEqual({
      pages: [makePage('p_first', [])],
      currentPageId: 'p_first',
    })
  })

  test('points bookmarks saved from skills.sh at GitHub and keeps their name, category, and date', () => {
    // Arrange
    const state = {
      bookmarks: {
        items: [
          {
            name: 'task',
            repo: 'vercel-labs/skills',
            url: 'https://skills.sh/vercel-labs/skills/task',
            categoryId: 'planning',
            bookmarkedAt: '2026-04-01T08:00:00.000Z',
          },
          {
            name: 'www-task',
            repo: 'acme/tools',
            url: 'https://www.skills.sh/acme/tools/www-task',
            bookmarkedAt: '2026-04-02T08:00:00.000Z',
          },
          {
            name: 'saved-from-github',
            repo: 'acme/tools',
            url: 'https://github.com/acme/tools/tree/main/skills/x',
            bookmarkedAt: '2026-04-03T08:00:00.000Z',
          },
        ],
        categories: [],
      },
    }

    // Act
    migrateState(state, 6)

    // Assert
    expect(state.bookmarks.items).toEqual([
      {
        name: 'task',
        repo: 'vercel-labs/skills',
        url: 'https://github.com/vercel-labs/skills',
        categoryId: 'planning',
        bookmarkedAt: '2026-04-01T08:00:00.000Z',
      },
      {
        name: 'www-task',
        repo: 'acme/tools',
        url: 'https://github.com/acme/tools',
        bookmarkedAt: '2026-04-02T08:00:00.000Z',
      },
      {
        name: 'saved-from-github',
        repo: 'acme/tools',
        url: 'https://github.com/acme/tools/tree/main/skills/x',
        bookmarkedAt: '2026-04-03T08:00:00.000Z',
      },
    ])
  })

  test.each([
    { repo: '' },
    { repo: 'not-a-repository' },
    { repo: 'owner/repo/extra' },
    { repo: 'site/open.feishu.cn' },
    { repo: 42 },
    {},
  ])(
    'turns a skills.sh bookmark without a usable repository ($repo) into one with no known source',
    (saved) => {
      // Arrange
      const state = {
        bookmarks: {
          items: [{ name: 'task', url: 'https://skills.sh/task', ...saved }],
        },
      }

      // Act
      migrateState(state, 6)

      // Assert
      expect(state.bookmarks.items).toEqual([
        { name: 'task', url: 'https://github.com/', repo: '' },
      ])
    },
  )

  test('leaves malformed pages, widgets, and bookmarks alone so no other setting is lost', () => {
    // Arrange
    const theme = makeCurrentTheme()
    const makeDamagedState = () => ({
      theme,
      dashboard: {
        pages: [null, 'page', { id: 'p_no_widgets' }, { widgets: [null, 7] }],
        currentPageId: null,
      },
      bookmarks: { items: [null, 'task', { name: 'no-url' }, { url: 'nope' }] },
    })
    const state = makeDamagedState()

    // Act
    migrateState(state, 6)

    // Assert
    expect(state).toEqual(makeDamagedState())
  })

  test.each([
    { dashboard: undefined, bookmarks: undefined },
    { dashboard: null, bookmarks: null },
    { dashboard: 'broken', bookmarks: 'broken' },
    { dashboard: { pages: 'broken' }, bookmarks: { items: 'broken' } },
  ])(
    'opens a profile whose dashboard and bookmarks are unreadable (%o)',
    (saved) => {
      // Arrange
      const state = { theme: makeCurrentTheme(), ...saved }

      // Act + Assert
      expect(() => migrateState(state, 6)).not.toThrow()
      expect(state.theme).toEqual(makeCurrentTheme())
    },
  )
})

describe('migrateState — v7 → v8 Welcome and Quick Actions removal', () => {
  test('opens a default v0.40.0 dashboard on Overview without the Welcome card or the Actions tab', () => {
    // Arrange — the untouched v0.40.0 default layout, with the Actions tab open.
    const state = {
      dashboard: {
        pages: [
          {
            id: 'p_overview',
            name: 'Overview',
            widgets: [
              { id: 'w_welcome', type: 'welcome', x: 0, y: 0, w: 6, h: 3 },
              { id: 'w_stats', type: 'stats', x: 0, y: 3, w: 3, h: 2 },
              { id: 'w_health', type: 'health', x: 3, y: 3, w: 3, h: 3 },
              { id: 'w_coverage', type: 'coverage', x: 0, y: 6, w: 6, h: 3 },
            ],
          },
          {
            id: 'p_actions',
            name: 'Actions',
            widgets: [
              { id: 'w_quick', type: 'quick-actions', x: 0, y: 0, w: 6, h: 3 },
            ],
          },
          {
            id: 'p_personal',
            name: 'Personal',
            widgets: [
              { id: 'w_bookmarks', type: 'bookmarks', x: 0, y: 0, w: 6, h: 4 },
            ],
          },
        ],
        currentPageId: 'p_actions',
        isEditMode: false,
        welcomeDismissed: true,
        lockPruneBannerDismissed: true,
        initialized: true,
      },
    }

    // Act
    migrateState(state, 7)

    // Assert — the banner dismissal stays, the Welcome dismissal goes.
    expect(state.dashboard).toEqual({
      pages: [
        {
          id: 'p_overview',
          name: 'Overview',
          widgets: [
            { id: 'w_stats', type: 'stats', x: 0, y: 3, w: 3, h: 2 },
            { id: 'w_health', type: 'health', x: 3, y: 3, w: 3, h: 3 },
            { id: 'w_coverage', type: 'coverage', x: 0, y: 6, w: 6, h: 3 },
          ],
        },
        {
          id: 'p_personal',
          name: 'Personal',
          widgets: [
            { id: 'w_bookmarks', type: 'bookmarks', x: 0, y: 0, w: 6, h: 4 },
          ],
        },
      ],
      currentPageId: 'p_overview',
      isEditMode: false,
      lockPruneBannerDismissed: true,
      initialized: true,
    })
  })

  test('keeps an Actions tab open when the user put another widget on it', () => {
    // Arrange
    const state = {
      dashboard: {
        pages: [
          {
            id: 'p_overview',
            name: 'Overview',
            widgets: [
              { id: 'w_coverage', type: 'coverage', x: 0, y: 0, w: 6, h: 3 },
            ],
          },
          {
            id: 'p_actions',
            name: 'Actions',
            widgets: [
              { id: 'w_quick', type: 'quick-actions', x: 0, y: 0, w: 6, h: 3 },
              { id: 'w_stats', type: 'stats', x: 1, y: 3, w: 5, h: 4 },
            ],
          },
        ],
        currentPageId: 'p_actions',
      },
    }

    // Act
    migrateState(state, 7)

    // Assert
    expect(state.dashboard).toEqual({
      pages: [
        {
          id: 'p_overview',
          name: 'Overview',
          widgets: [
            { id: 'w_coverage', type: 'coverage', x: 0, y: 0, w: 6, h: 3 },
          ],
        },
        {
          id: 'p_actions',
          name: 'Actions',
          widgets: [{ id: 'w_stats', type: 'stats', x: 1, y: 3, w: 5, h: 4 }],
        },
      ],
      currentPageId: 'p_actions',
    })
  })

  test('leaves one empty tab when every tab held only the removed widgets', () => {
    // Arrange
    const state = {
      dashboard: {
        pages: [
          {
            id: 'p_first',
            name: 'First',
            widgets: [
              { id: 'w_welcome', type: 'welcome', x: 0, y: 0, w: 6, h: 3 },
            ],
          },
          {
            id: 'p_second',
            name: 'Second',
            widgets: [
              { id: 'w_quick', type: 'quick-actions', x: 0, y: 0, w: 6, h: 3 },
            ],
          },
        ],
        currentPageId: 'p_second',
      },
    }

    // Act
    migrateState(state, 7)

    // Assert
    expect(state.dashboard).toEqual({
      pages: [{ id: 'p_first', name: 'First', widgets: [] }],
      currentPageId: 'p_first',
    })
  })

  test.each([
    { dashboard: undefined },
    { dashboard: null },
    { dashboard: 'broken' },
    { dashboard: { pages: 'broken' } },
    {
      dashboard: {
        pages: [null, 'page', { id: 'p_no_widgets' }, { widgets: [null, 7] }],
      },
    },
  ])(
    'keeps the theme and bookmarks beside a damaged dashboard (%o)',
    (saved) => {
      // Arrange
      const state = {
        ...saved,
        theme: {
          hue: 195,
          chroma: 0.16,
          mode: 'dark' as const,
          modePreference: 'dark' as const,
          preset: 'cyan' as const,
        },
        bookmarks: { items: [{ name: 'task' }], categories: [] },
      }

      // Act
      migrateState(state, 7)

      // Assert
      expect(state).toEqual({
        ...saved,
        theme: {
          hue: 195,
          chroma: 0.16,
          mode: 'dark',
          modePreference: 'dark',
          preset: 'cyan',
        },
        bookmarks: { items: [{ name: 'task' }], categories: [] },
      })
    },
  )
})

describe('migrateState — drift guard', () => {
  test('migrates from every supported version without throwing when a new schema version ships', () => {
    // Act & Assert — if PERSIST_STATE_VERSION is bumped without adding a
    // matching migrateVNToV(N+1) branch, the switch's default-case throw fires
    // here. Keep each iteration producing a valid theme so regressions in a
    // specific version's handler surface as a concrete failure.
    for (let v = 0; v < PERSIST_STATE_VERSION; v++) {
      const state = {
        theme: {
          hue: 195,
          mode: 'dark' as const,
          preset: 'cyan',
          presetType: 'color',
        } as unknown as LegacyTheme,
      }
      expect(() => migrateState(state, v)).not.toThrow()
      expect(state.theme).toBeDefined()
    }
  })

  test('keeps saved bookmarks when the stored version number is text', () => {
    // Arrange — an unknown version throws, and the storage middleware then
    // deletes every saved setting.
    const state = {
      bookmarks: { items: [{ name: 'task' }], categories: [] },
      dashboard: { pages: [], currentPageId: null, welcomeDismissed: true },
    }

    // Act
    migrateState(state, '7' as unknown as number)

    // Assert
    expect(state).toEqual({
      bookmarks: { items: [{ name: 'task' }], categories: [] },
      dashboard: { pages: [], currentPageId: null },
    })
  })

  test('fails fast with a clear error for a corrupted out-of-band source version', () => {
    // Arrange — a negative or out-of-band version (corrupted localStorage)
    // should fail fast with a clear error pointing at the missing branch.
    const state = {
      theme: {
        hue: 0,
        chroma: 0,
        mode: 'dark' as const,
        modePreference: 'dark' as const,
        preset: 'neutral-dark' as const,
      },
    }

    // Act & Assert
    expect(() => migrateState(state, -1)).toThrow(/no path from v-1/)
  })
})
