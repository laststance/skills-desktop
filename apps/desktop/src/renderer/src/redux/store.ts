import {
  createNoopStorage,
  createStorageMiddleware,
} from '@laststance/redux-storage-middleware'
import { combineReducers, configureStore } from '@reduxjs/toolkit'
import { setupListeners } from '@reduxjs/toolkit/query'
import { toast } from 'sonner'
import { match } from 'ts-pattern'

import { PERSIST_STATE_VERSION, PERSIST_STORAGE_KEY } from '@/shared/constants'

import { installThemeSubscriptions, listenerMiddleware } from './listener'
import { migrateState } from './migrations'
import { createRendererPreferencesPersistence } from './rendererPreferencesPersistence'
import { createReportingLocalStorage } from './reportingLocalStorage'
import activityReducer from './slices/activitySlice'
import agentsReducer from './slices/agentsSlice'
import bookmarkReducer from './slices/bookmarkSlice'
import dashboardReducer from './slices/dashboardSlice'
import protectionReducer from './slices/protectionSlice'
import protectReducer from './slices/protectSlice'
import rendererPreferencesReducer from './slices/rendererPreferencesSlice'
import settingsReducer from './slices/settingsSlice'
import skillLockReducer from './slices/skillLockSlice'
import skillsReducer from './slices/skillsSlice'
import themeReducer from './slices/themeSlice'
import uiReducer from './slices/uiSlice'
import updateReducer from './slices/updateSlice'
import widgetPickerReducer from './slices/widgetPickerSlice'

const rootReducer = combineReducers({
  theme: themeReducer,
  skills: skillsReducer,
  agents: agentsReducer,
  bookmarks: bookmarkReducer,
  protect: protectReducer,
  // Mirrors `protection:check`. Not persisted: only the disk knows the state.
  protection: protectionReducer,
  rendererPreferences: rendererPreferencesReducer,
  ui: uiReducer,
  update: updateReducer,
  dashboard: dashboardReducer,
  // Mirrors the skills CLI lock file on disk. Intentionally NOT persisted —
  // a cached stale count is wrong the moment a skill is deleted outside the app.
  skillLock: skillLockReducer,
  // Picker hover/focus preview state. Intentionally NOT persisted — last-hovered
  // widget shouldn't survive an app restart.
  widgetPicker: widgetPickerReducer,
  // Mirrors main-process settings.json. Intentionally NOT listed in
  // the redux-storage-middleware `slices` array — persistence is owned
  // by main, so layering localStorage here would create a dual-write race.
  // Both the Settings window (General → Default tab) and the main window
  // (SkillDetail tab buttons) read and write `defaultSkillTab` here.
  settings: settingsReducer,
  // Mirrors main-process activity-log.json (Activity Timeline widget).
  // Like `settings`, NOT in the redux-storage-middleware `slices` array —
  // persistence is owned by main, so localStorage here would dual-write.
  activity: activityReducer,
})

type RootReducerState = ReturnType<typeof rootReducer>

/**
 * Tell the user when settings stop reaching disk. The shared warning ends after recovery.
 * Fires from {@link createReportingLocalStorage} when a save is rejected —
 * private mode, a disabled storage partition, or a full quota — because until
 * then the failure is a console line nobody reads. The copy names every
 * persisted slice, not just one: `slices` below covers theme, bookmarks and
 * dashboard too, and an unsaved edit to any of them can be lost.
 * @returns `true` once the toast has been published, so the adapter can latch; `false` while hydration is still running and nothing would be shown
 * @example warnPersistedStateNotSaved() // => true, and a non-expiring error toast
 */
function warnPersistedStateNotSaved(
  scope: 'app' | 'renderer' = 'app',
): boolean {
  // The one undebounced write is the persist-version migration inside
  // `rehydrate`, a microtask after this module evaluates — before React has
  // rendered the Toaster, where a published toast is dropped on the floor.
  // Reporting "not delivered" leaves the warning unspent for the next save,
  // which is debounced by 300ms and therefore always lands after mount.
  // Hydration that fails outright never flips this, but it also stops every
  // save (`saveHandler` is gated on the hydrated state), so nothing goes unreported.
  if (!storageApi.hasHydrated()) return false

  toast.error(
    // scope is 'app' | 'renderer'.
    match(scope)
      .with('renderer', () => 'Preview preferences could not be saved')
      .with('app', () => 'Settings could not be saved')
      .exhaustive(),
    {
      // scope is 'app' | 'renderer'.
      description: match(scope)
        .with(
          'renderer',
          () =>
            'Your preview choice still applies now, but may reset after restart. The update notice may appear again because preferences could not be saved.',
        )
        .with(
          'app',
          () =>
            'Your latest changes are unsaved. Keep the app open and switch views to retry.',
        )
        .exhaustive(),
      // Non-expiring: this is the one warning the user gets, and a 4-second
      // auto-dismiss can be missed entirely.
      // scope is 'app' | 'renderer'.
      id: match(scope)
        .with('app', () => PERSIST_STORAGE_KEY)
        .with('renderer', () => undefined)
        .exhaustive(),
      duration: Infinity,
    },
  )
  return true
}

const appStateStorage = createReportingLocalStorage(
  () => warnPersistedStateNotSaved(),
  (recovered) => {
    // recovered is boolean.
    match(recovered)
      .with(true, () => {
        toast.dismiss(PERSIST_STORAGE_KEY)
      })
      .with(false, () => undefined)
      .exhaustive()
  },
)
// Settings hydrates the shared theme and receives live broadcasts. Only the primary
// window owns this record, which also contains the user's bookmarks and dashboard.
const isSettingsWindow = globalThis.location?.pathname.endsWith(
  '/settings/index.html',
)
const {
  middleware: storageMiddleware,
  reducer,
  api: storageApi,
} = createStorageMiddleware<RootReducerState>({
  rootReducer,
  key: PERSIST_STORAGE_KEY,
  slices: ['theme', 'bookmarks', 'protect', 'dashboard'],
  version: PERSIST_STATE_VERSION,
  migrate: migrateState,
  storage: isSettingsWindow
    ? { ...createNoopStorage(), getItem: appStateStorage.getItem }
    : appStateStorage,
})

const preferencesPersistence = createRendererPreferencesPersistence(
  reducer,
  () => warnPersistedStateNotSaved('renderer'),
)

export const store = configureStore({
  reducer: preferencesPersistence.reducer,
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware()
      .prepend(listenerMiddleware.middleware)
      .concat(storageMiddleware, preferencesPersistence.middleware),
})

if (
  typeof window !== 'undefined' &&
  typeof window.addEventListener === 'function'
) {
  const unsubscribePreferences =
    preferencesPersistence.subscribeToStorage(window)
  import.meta.hot?.dispose(unsubscribePreferences)
}

setupListeners(store.dispatch)

// Window-level theme subscriptions (OS appearance + the other window's
// broadcast). Installed here rather than from the hydration listener because
// the storage middleware does not dispatch ACTION_HYDRATE_COMPLETE when
// localStorage is still empty, so a first launch would get neither.
installThemeSubscriptions(store)

export type RootState = ReturnType<typeof store.getState>
export type AppDispatch = typeof store.dispatch
export type AppStore = typeof store
