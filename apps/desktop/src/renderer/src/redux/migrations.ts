import type {
  WidgetSize,
  WidgetType,
} from '@/renderer/src/components/dashboard/types'
import {
  toGridColumnSpan,
  toGridRowSpan,
} from '@/renderer/src/components/dashboard/types'
import {
  COLOR_PRESET_CHROMA,
  PERSIST_STATE_VERSION,
  THEME_PRESETS,
} from '@/shared/constants'
import { toSkillName } from '@/shared/types'

import { STARTER_CATEGORIES } from './bookmarkCategories'
import type { ProtectedSkill } from './slices/protectSlice'
import type { ThemeState } from './slices/themeSlice'

/**
 * Shape of state passed to migrations by `@laststance/redux-storage-middleware`.
 * Each slice is optional because legacy payloads may be partial or corrupted.
 * Kept intentionally loose — migrations run before slice reducers validate,
 * so we accept `unknown` inputs but write a valid shape on success.
 *
 * `dashboard` is typed as `unknown` because the v1 → v2 migration walks legacy
 * widget structures that pre-date the current `DashboardState`; importing the
 * v2 type here would force-cast every legacy field. The migration narrows
 * locally before mutating.
 */
export interface MigratableState {
  theme?: ThemeState
  dashboard?: unknown
  /**
   * Locked skill names in v4 and earlier, {@link ProtectedSkill} records from
   * v5. Typed `unknown` because {@link migrateV4ToV5} reads the legacy array
   * shape before writing the current one.
   */
  bookmarks?: unknown
  protect?: unknown
}

/**
 * v4 floor — the Symlink Health widget's `minSize.h` grew 2 → 3 after its
 * "Scan issues" action row clipped against the card's bottom edge at h=2.
 * **Mirror** of `WIDGET_REGISTRY['health'].minSize` in
 * `src/renderer/src/components/dashboard/widgets/registry.ts`. Lives here as a
 * plain map so this module stays free of the widget-component graph (lucide
 * icons, slice imports), preventing a circular import via the renderer
 * bootstrap path.
 *
 * **When you bump a widget's `minSize` in the registry, add the new floor
 * here AND ship a new migration.** Otherwise persisted layouts on the prior
 * floor will silently violate the registry constraint after upgrade.
 */
export const V4_WIDGET_MIN_SIZES = {
  health: { w: toGridColumnSpan(2), h: toGridRowSpan(3) },
} as const satisfies Partial<Record<WidgetType, WidgetSize>>

/**
 * v0 → v1 migration for the theme slice. The old shape carried a
 * `presetType: 'color' | 'neutral'` discriminator; v1 replaces that with a
 * numeric `chroma` scalar so the same OKLCH formula drives both ramps. When
 * a persisted v0 payload names a known preset, we prefer
 * `THEME_PRESETS[preset].chroma` over the `presetType` heuristic — otherwise
 * a tampered payload like `{ preset: 'cyan', presetType: undefined }` would
 * land as `chroma: 0` (grayscale cyan) until the user manually reselects.
 */
function migrateV0ToV1(state: MigratableState): void {
  // Null, undefined, or non-object theme slot: drop it so the reducer's
  // initial state takes over. Prevents downstream `state.theme.hue` reads
  // from crashing when legacy storage was tampered with or half-written.
  if (!state.theme || typeof state.theme !== 'object') {
    delete state.theme
    return
  }
  const legacy = state.theme as {
    hue?: number
    mode?: 'light' | 'dark'
    preset?: string
    presetType?: 'color' | 'neutral'
  }
  const presetIsValid =
    typeof legacy.preset === 'string' && legacy.preset in THEME_PRESETS
  const resolvedPreset: ThemeState['preset'] = presetIsValid
    ? (legacy.preset as ThemeState['preset'])
    : 'neutral-dark'
  const presetConfig = THEME_PRESETS[resolvedPreset]
  state.theme = {
    hue: presetConfig.hue,
    chroma:
      presetConfig.chroma ||
      (legacy.presetType === 'color' ? COLOR_PRESET_CHROMA : 0),
    mode:
      legacy.mode === 'light' || legacy.mode === 'dark' ? legacy.mode : 'dark',
    preset: resolvedPreset,
  } as ThemeState
}

/**
 * Walk every persisted dashboard widget and clamp `{w,h}` upward to a per-type
 * floor — the engine behind the v3 → v4 dashboard migration. When a widget's
 * registry `minSize` grows, layouts persisted on the old floor must be rewritten
 * in storage; otherwise react-grid-layout re-clamps them mid-render and shoves
 * the user's arranged neighbors. Mutates
 * `state.dashboard` in place and no-ops when the slice is missing or malformed
 * (a thrown migration makes the storage middleware wipe every persisted slice).
 *
 * @param state - migratable persisted state; `dashboard` may be any shape.
 * @param floors - per-widget-type minimum `{w,h}`; types absent are untouched.
 * @param migrationName - label used in the dev-only malformed-entry warnings.
 * @returns nothing — `state.dashboard` is mutated in place.
 * @example
 * // health persisted at h:2 is raised to the v4 floor h:3
 * clampPersistedWidgetSizes(state, V4_WIDGET_MIN_SIZES, 'migrateV3ToV4')
 */
function clampPersistedWidgetSizes(
  state: MigratableState,
  floors: Partial<Record<string, WidgetSize>>,
  migrationName: string,
): void {
  if (!state.dashboard || typeof state.dashboard !== 'object') return
  const dashboard = state.dashboard as {
    pages?: Array<{
      widgets?: Array<{ type?: string; w?: number; h?: number }>
    } | null>
  }
  if (!Array.isArray(dashboard.pages)) return

  for (const [pageIndex, page] of dashboard.pages.entries()) {
    // A `null` or non-object page entry would crash on the next dereference;
    // when migrate() throws, `@laststance/redux-storage-middleware` calls
    // `storage.removeItem(key)` and the user loses every persisted slice
    // (theme, bookmarks, dashboard) on a single corrupt array element.
    if (!page || typeof page !== 'object') {
      // Dev-only diagnostic so "my dashboard is partially missing widgets"
      // bug reports point at a concrete cause; silent in prod to keep the
      // console clean for users.
      /* v8 ignore next -- DEV-only console.warn; vitest always runs with import.meta.env.DEV=true, so the prod (false) branch is unreachable in this lane */
      if (import.meta.env.DEV) {
        console.warn(
          `${migrationName}: skipping malformed page at index ${pageIndex}`,
        )
      }
      continue
    }
    if (!Array.isArray(page.widgets)) continue
    for (const widget of page.widgets) {
      // Same defense as the page guard above — a `null` widget would crash on
      // `widget.type` and trigger the same total-wipe path.
      if (!widget || typeof widget !== 'object') {
        /* v8 ignore next -- DEV-only console.warn; vitest always runs with import.meta.env.DEV=true, so the prod (false) branch is unreachable in this lane */
        if (import.meta.env.DEV) {
          console.warn(
            `${migrationName}: skipping malformed widget on page ${pageIndex}`,
          )
        }
        continue
      }
      if (!widget.type) continue
      // `floors` is already string-keyed, so indexing with `widget.type`
      // (string) needs no cast — the lookup is `{ w, h } | undefined` and the
      // guard below recovers "type not in this version's floor map" semantics.
      const min = floors[widget.type]
      if (!min) continue
      if (typeof widget.w === 'number' && widget.w < min.w) widget.w = min.w
      if (typeof widget.h === 'number' && widget.h < min.h) widget.h = min.h
    }
  }
}

/**
 * v2 → v3 migration for the theme slice. v3 introduces `modePreference`
 * (the user's *choice* of light / dark / system) alongside the existing
 * `mode` (the *resolved* value applied to <html>). v2 users only had
 * `mode`, so seed `modePreference` from it — they explicitly picked
 * light or dark before, and silently upgrading them to "system" would
 * make their app start auto-flipping with the OS without notice.
 *
 * `mode` itself is also normalized: anything other than 'light' / 'dark'
 * (tampered storage, future variants) collapses to 'dark' so both fields
 * agree on a sane default.
 */
function migrateV2ToV3(state: MigratableState): void {
  // Null, undefined, or non-object theme slot: drop it so the reducer's
  // initial state takes over. Matches the v0 → v1 defensive style.
  if (!state.theme || typeof state.theme !== 'object') {
    delete state.theme
    return
  }
  const legacy = state.theme as { mode?: 'light' | 'dark' }
  const resolved: 'light' | 'dark' =
    legacy.mode === 'light' || legacy.mode === 'dark' ? legacy.mode : 'dark'
  state.theme = {
    ...state.theme,
    mode: resolved,
    modePreference: resolved,
  }
}

/**
 * v3 → v4 migration for the dashboard slice. The Symlink Health widget's
 * `minSize.h` grew 2 → 3 so its "Scan issues" action row stops clipping
 * against the card's bottom edge. Layouts persisted at the old
 * `h: 2` are clamped up to the v4 floor; react-grid-layout's default vertical
 * compactor then reflows any widget the taller card now overlaps on first
 * render (and re-persists the result via `onLayoutChange`), so only the size
 * needs rewriting here. Delegates to {@link clampPersistedWidgetSizes}.
 */
function migrateV3ToV4(state: MigratableState): void {
  clampPersistedWidgetSizes(state, V4_WIDGET_MIN_SIZES, 'migrateV3ToV4')
}

/**
 * v4 → v5 migration for the protect slice. v4 persisted bare skill names, so a
 * rename left the lock pointing at a name nothing resolves to and the renamed
 * skill came back unlocked. v5 stores {@link ProtectedSkill} records that also
 * carry the directory inode. No inode can be invented for an existing payload
 * — `lstat` results are not persisted — so every upgraded lock ships without
 * one. Later versions read only the names, see {@link ProtectedSkill}.
 *
 * Never throws on a malformed payload: `migrate()` rejecting makes
 * `@laststance/redux-storage-middleware` `removeItem` the whole key, which
 * would cost the user their theme, bookmarks and dashboard as well. A `protect`
 * slot that is not an array of names is dropped so the reducer's initialState
 * takes over — same defensive style as {@link migrateV0ToV1}.
 */
function migrateV4ToV5(state: MigratableState): void {
  if (!state.protect || typeof state.protect !== 'object') {
    delete state.protect
    return
  }
  const legacy = state.protect as { items?: unknown }
  if (!Array.isArray(legacy.items)) {
    delete state.protect
    return
  }
  state.protect = {
    // Non-string entries (tampered or half-written storage) are dropped rather
    // than wrapped — a `{ name: 42 }` lock would never match a scanned row and
    // would sit in the list forever.
    items: legacy.items
      .filter((name) => typeof name === 'string')
      .map((name): ProtectedSkill => ({ name: toSkillName(name) })),
  }
}

/** Initialize only the absent v5 category registry. Previously edited and empty registries are authoritative.
 * @example migrateV5ToV6({ bookmarks: { items: [] } })
 */
function migrateV5ToV6(state: MigratableState): void {
  const old = state.bookmarks
  if (!old || typeof old !== 'object' || Array.isArray(old)) {
    delete state.bookmarks
    return
  }
  const slot = old as { items?: unknown; categories?: unknown }
  state.bookmarks = {
    ...slot,
    items: Array.isArray(slot.items) ? slot.items : [],
    categories: Array.isArray(slot.categories)
      ? slot.categories
      : STARTER_CATEGORIES,
  }
}

/** Dashboard widgets that v7 no longer ships. Neither has a registry entry. */
const V7_REMOVED_WIDGET_TYPES: ReadonlySet<unknown> = new Set([
  'trending',
  'whats-new',
])

/** Dashboard widgets that v8 no longer ships. Neither has a registry entry. */
const V8_REMOVED_WIDGET_TYPES: ReadonlySet<unknown> = new Set([
  'welcome',
  'quick-actions',
])

/**
 * Drop widgets the app no longer ships from every persisted dashboard page.
 * A page goes away only when this step emptied it: a page the user left empty
 * stays, and so does the last page, because the dashboard always shows one.
 * Surviving widgets keep their saved position and size.
 *
 * Never throws on a malformed payload: a rejecting `migrate()` makes the
 * storage middleware remove the whole key. Malformed entries stay as they are.
 *
 * @param state - migratable persisted state; `dashboard` may be any shape.
 * @param removedTypes - widget types that this schema version stopped shipping.
 * @returns nothing — `state.dashboard` is mutated in place.
 * @example
 * // pages: [Overview, Discovery(trending, whats-new)] → [Overview]
 * removeRetiredWidgets(state, V7_REMOVED_WIDGET_TYPES)
 */
function removeRetiredWidgets(
  state: MigratableState,
  removedTypes: ReadonlySet<unknown>,
): void {
  if (!state.dashboard || typeof state.dashboard !== 'object') return
  const dashboard = state.dashboard as {
    pages?: unknown
    currentPageId?: unknown
  }
  if (!Array.isArray(dashboard.pages)) return

  const emptiedPages: { id?: unknown; widgets: unknown[] }[] = []
  for (const page of dashboard.pages as unknown[]) {
    if (!hasWidgetList(page)) continue
    const keptWidgets = page.widgets.filter(
      (widget) =>
        !widget ||
        typeof widget !== 'object' ||
        !removedTypes.has((widget as { type?: unknown }).type),
    )
    // Untouched pages, empty ones included, are the user's own arrangement.
    if (keptWidgets.length === page.widgets.length) continue
    page.widgets = keptWidgets
    if (keptWidgets.length === 0) emptiedPages.push(page)
  }
  if (emptiedPages.length === 0) return

  // With no other usable page left, keep the first emptied one.
  const usablePageCount = (dashboard.pages as unknown[]).filter(
    hasWidgetList,
  ).length
  const removedPages = new Set<unknown>(
    emptiedPages.length === usablePageCount
      ? emptiedPages.slice(1)
      : emptiedPages,
  )
  dashboard.pages = (dashboard.pages as unknown[]).filter(
    (page) => !removedPages.has(page),
  )
  const isCurrentPageRemoved = [...removedPages].some(
    (page) => (page as { id?: unknown }).id === dashboard.currentPageId,
  )
  if (isCurrentPageRemoved) {
    const firstPage = (dashboard.pages as unknown[]).find(hasWidgetList)
    dashboard.currentPageId = firstPage?.id ?? null
  }
}

/** Narrow a persisted page entry to one whose widgets can be read.
 * @example hasWidgetList({ id: 'p_1', widgets: [] }) // => true
 */
function hasWidgetList(
  page: unknown,
): page is { id?: unknown; widgets: unknown[] } {
  return (
    page !== null &&
    typeof page === 'object' &&
    Array.isArray((page as { widgets?: unknown }).widgets)
  )
}

/**
 * A GitHub `owner/repo` pair, the only repository shape a link can be built from.
 * `site/` is not an owner: skills.sh used `site/<domain>` for skills that a
 * website hosts, and older versions saved that path as the repository.
 */
const GITHUB_REPOSITORY_PATTERN = /^(?!site\/)[A-Za-z0-9][\w-]*\/[\w.-]+$/

/**
 * Point bookmarks saved from skills.sh at GitHub, so no saved link opens the
 * listing site the app stopped trusting. A bookmark without a usable
 * repository gets the shape the app already uses for "no known repository".
 * Entries that are not objects, or whose URL is not text, stay as they are.
 *
 * @param state - migratable persisted state; `bookmarks` may be any shape.
 * @returns nothing — bookmark entries are mutated in place.
 * @example
 * // { repo: 'vercel-labs/skills', url: 'https://skills.sh/vercel-labs/skills/task' }
 * // → url: 'https://github.com/vercel-labs/skills'
 */
function relinkRegistryBookmarks(state: MigratableState): void {
  const items = (state.bookmarks as { items?: unknown } | null | undefined)
    ?.items
  if (!Array.isArray(items)) return
  for (const item of items as unknown[]) {
    if (!item || typeof item !== 'object') continue
    const bookmark = item as { repo?: unknown; url?: unknown }
    if (typeof bookmark.url !== 'string') continue
    const hostname = URL.parse(bookmark.url)?.hostname
    if (hostname !== 'skills.sh' && hostname !== 'www.skills.sh') continue
    if (
      typeof bookmark.repo === 'string' &&
      GITHUB_REPOSITORY_PATTERN.test(bookmark.repo)
    ) {
      bookmark.url = `https://github.com/${bookmark.repo}`
      continue
    }
    bookmark.repo = ''
    bookmark.url = 'https://github.com/'
  }
}

/**
 * v6 → v7 migration for the Marketplace removal. Clears what the removed
 * screens left behind: their dashboard widgets and their skills.sh links.
 */
function migrateV6ToV7(state: MigratableState): void {
  removeRetiredWidgets(state, V7_REMOVED_WIDGET_TYPES)
  relinkRegistryBookmarks(state)
}

/**
 * v7 → v8 migration for the Welcome and Quick Actions removal. Drops both
 * widgets from the saved dashboard, and with them the Actions page unless the
 * user put another widget there. Also drops the Welcome dismissal flag, which
 * nothing reads any more. Saved positions stay: react-grid-layout moves the
 * remaining widgets up on mount and saves the result.
 */
function migrateV7ToV8(state: MigratableState): void {
  removeRetiredWidgets(state, V8_REMOVED_WIDGET_TYPES)
  if (state.dashboard && typeof state.dashboard === 'object') {
    delete (state.dashboard as { welcomeDismissed?: unknown }).welcomeDismissed
  }
}

/**
 * Chain migrations up to `PERSIST_STATE_VERSION`. Each `case` must advance
 * `current` to the next schema version; unknown sources throw so bumping
 * `PERSIST_STATE_VERSION` without adding a migration fails loudly in tests
 * instead of silently persisting a stale shape.
 *
 * This function lives in its own module so `store.test.ts` and
 * `migrations.test.ts` can exercise it without booting the full
 * storage-middleware pipeline.
 */
export function migrateState<T extends MigratableState>(
  state: T,
  oldVersion: number,
): T {
  // Storage is untyped. A version saved as text would match no case below, and
  // the throw makes the middleware delete every saved setting.
  let current = Number(oldVersion)
  while (current < PERSIST_STATE_VERSION) {
    switch (current) {
      case 0:
        migrateV0ToV1(state)
        current = 1
        break
      case 1:
        // v2 only resized the Quick Actions widget, which v8 removes.
        current = 2
        break
      case 2:
        migrateV2ToV3(state)
        current = 3
        break
      case 3:
        migrateV3ToV4(state)
        current = 4
        break
      case 4:
        migrateV4ToV5(state)
        current = 5
        break
      case 5:
        migrateV5ToV6(state)
        current = 6
        break
      case 6:
        migrateV6ToV7(state)
        current = 7
        break
      case 7:
        migrateV7ToV8(state)
        current = 8
        break
      default:
        throw new Error(
          `migrateState: no path from v${current} to v${PERSIST_STATE_VERSION}. ` +
            `Add a migrateV${current}ToV${current + 1} branch.`,
        )
    }
  }
  return state
}
