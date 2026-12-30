import { createStorageMiddleware } from '@laststance/redux-storage-middleware'
import type { Middleware, Reducer } from '@reduxjs/toolkit'
import { match, P } from 'ts-pattern'

import {
  MARKDOWN_PREVIEW_MODE_KEY,
  PANEL_MIN_WIDTH_PX,
  RELEASE_NOTES_LAST_SEEN_VERSION_KEY,
  RENDERER_PREFERENCES_STORAGE_KEY,
  SIDEBAR_MAX_WIDTH_PX,
  SIDEBAR_MIN_WIDTH_PX,
} from '@/shared/constants'

import { createReportingLocalStorage } from './reportingLocalStorage'
import {
  markReleaseNotesSeen,
  rendererPreferencesHydrated,
  setInspectorOpen,
  setInspectorWidthPx,
  setMarkdownPreviewMode,
  setSidebarWidthPx,
  setSkillsViewMode,
  syncRendererPreferences,
  type RendererPreferencesState,
} from './slices/rendererPreferencesSlice'

type Preferences = Omit<RendererPreferencesState, 'hydrated'>

type PreferenceName = keyof Preferences

/** All that persistence has to know about one saved field. */
interface PreferenceField<Value> {
  /** Accepts a stored value; anything else loads as `fallback`. */
  isValid: (value: unknown) => value is Value
  fallback: Value
  /** True for a field that data saved by an older version does not have. */
  isNew: boolean
  /** The action a user choice for this field dispatches. */
  isEdit: (action: unknown) => boolean
}

/**
 * The single list of saved fields; everything below derives from it. A field
 * of {@link RendererPreferencesState} that is missing here does not compile.
 */
const PREFERENCE_FIELDS: {
  [Name in PreferenceName]: PreferenceField<Preferences[Name]>
} = {
  skillsViewMode: {
    isValid: (value) => value === 'list' || value === 'tree',
    fallback: 'list',
    isNew: true,
    isEdit: setSkillsViewMode.match,
  },
  markdownPreviewMode: {
    isValid: (value) => value === 'code' || value === 'reading',
    fallback: 'code',
    isNew: false,
    isEdit: setMarkdownPreviewMode.match,
  },
  lastSeenVersion: {
    isValid: (value): value is string | null =>
      value === null || (typeof value === 'string' && value.length > 0),
    fallback: null,
    isNew: false,
    isEdit: markReleaseNotesSeen.match,
  },
  inspectorOpen: {
    isValid: (value) => typeof value === 'boolean',
    fallback: true,
    isNew: true,
    isEdit: setInspectorOpen.match,
  },
  inspectorWidthPx: {
    // A width under the pane's floor was never on screen.
    isValid: (value): value is number | null =>
      value === null ||
      (typeof value === 'number' &&
        Number.isFinite(value) &&
        value >= PANEL_MIN_WIDTH_PX),
    fallback: null,
    isNew: true,
    isEdit: setInspectorWidthPx.match,
  },
  sidebarWidthPx: {
    // A width outside the limits was never on screen.
    isValid: (value): value is number | null =>
      value === null ||
      (typeof value === 'number' &&
        value >= SIDEBAR_MIN_WIDTH_PX &&
        value <= SIDEBAR_MAX_WIDTH_PX),
    fallback: null,
    isNew: true,
    isEdit: setSidebarWidthPx.match,
  },
}

/** Narrows an object key to a saved field.
 * @example isPreferenceName('inspectorOpen') // => true
 */
function isPreferenceName(name: string): name is PreferenceName {
  return name in PREFERENCE_FIELDS
}

const PREFERENCE_NAMES = Object.keys(PREFERENCE_FIELDS).filter(isPreferenceName)

/**
 * Builds a full set of saved fields by asking for each one, for every place
 * that chooses between a local, a stored and a default value.
 * @param pick - Returns the value for one field.
 * @example mapPreferences((name) => stored[name])
 */
function mapPreferences(
  pick: <Name extends PreferenceName>(name: Name) => Preferences[Name],
): Preferences {
  return {
    skillsViewMode: pick('skillsViewMode'),
    markdownPreviewMode: pick('markdownPreviewMode'),
    lastSeenVersion: pick('lastSeenVersion'),
    inspectorOpen: pick('inspectorOpen'),
    inspectorWidthPx: pick('inspectorWidthPx'),
    sidebarWidthPx: pick('sidebarWidthPx'),
  }
}

/** Reads one stored property without trusting the stored value's type.
 * @example readStoredField({ inspectorOpen: 'no' }, 'inspectorOpen') // => 'no'
 */
function readStoredField(value: object, name: PreferenceName): unknown {
  return Object.entries(value).find(([key]) => key === name)?.[1]
}

/** Validates current or legacy fields before {@link parsePreferences} normalizes a remote notification.
 * @example isCompletePreferences({ markdownPreviewMode: 'reading', lastSeenVersion: null })
 */
function isCompletePreferences(value: object): boolean {
  return PREFERENCE_NAMES.every((name) =>
    name in value
      ? PREFERENCE_FIELDS[name].isValid(readStoredField(value, name))
      : PREFERENCE_FIELDS[name].isNew,
  )
}

/** Validates untrusted storage before middleware hydration or a cross-window adoption.
 * @example normalizePreferences({ markdownPreviewMode: 'reading' })
 */
function normalizePreferences(value: unknown): Preferences {
  const candidate = typeof value === 'object' && value !== null ? value : {}
  return mapPreferences((name) => {
    const field = PREFERENCE_FIELDS[name]
    const stored = readStoredField(candidate, name)
    return field.isValid(stored) ? stored : field.fallback
  })
}

/** Reads only the dedicated middleware envelope; malformed events cannot reset a live choice.
 * @example parsePreferences('{"version":1,"state":{"rendererPreferences":{}}}')
 */
function parsePreferences(
  raw: string | null,
  strictFields = false,
): Preferences | null {
  // raw is string | null.
  return match(raw)
    .with(null, () => null)
    .with(P.nonNullable, (raw) => {
      try {
        const parsed: unknown = JSON.parse(raw)
        // Unknown envelopes stay untouched so future formats are never mistaken for legacy data.
        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          !('version' in parsed) ||
          parsed.version !== 1 ||
          !('state' in parsed) ||
          typeof parsed.state !== 'object' ||
          parsed.state === null ||
          !('rendererPreferences' in parsed.state)
        ) {
          return null
        }
        const preferences = parsed.state.rendererPreferences
        if (
          typeof preferences !== 'object' ||
          preferences === null ||
          Array.isArray(preferences)
        )
          return null
        // Hydration rescues valid sibling fields; malformed notifications cannot reset a live choice.
        if (strictFields && !isCompletePreferences(preferences)) return null
        return normalizePreferences(preferences)
      } catch {
        return null
      }
    })
    .exhaustive()
}

/** Serializes only durable fields, excluding the runtime hydration flag.
 * @example serializePreferences({ markdownPreviewMode: 'code', lastSeenVersion: null })
 */
function serializePreferences(preferences: Preferences): string {
  return JSON.stringify({
    version: 1,
    state: { rendererPreferences: preferences },
  })
}

/**
 * Persists renderer choices through the installed storage middleware, independently of main-owned settings.
 * Called by store creation and isolated persistence tests. Local actions mark individual fields dirty;
 * delayed saves merge those fields with current disk values so a second window cannot undo another choice.
 * Legacy keys remain available for rollback and for a failed migration write.
 * @param rootReducer - Combined reducer containing the renderer preference slice.
 * @param reportWriteFailure - Existing user-facing save warning, latched only after delivery.
 * @example const persistence = createRendererPreferencesPersistence(rootReducer, reportFailure)
 */
export function createRendererPreferencesPersistence<
  S extends { rendererPreferences: RendererPreferencesState },
>(rootReducer: Reducer<S>, reportWriteFailure: (error: unknown) => boolean) {
  const dirty = new Set<keyof Preferences>()
  const edited = new Set<keyof Preferences>()
  let storeApi: Parameters<Middleware<object, S>>[0] | undefined
  let saved: Preferences | undefined
  let observed = normalizePreferences(null)
  let canonicalPresent = false
  let readFailed = false
  let hydrationComplete = false
  let startupReadFailed = false
  let failureReported = false
  const reportFailure = (error: unknown): boolean => {
    // failureReported is boolean.
    match(failureReported)
      .with(false, () => {
        failureReported = reportWriteFailure(error)
      })
      .with(true, () => undefined)
      .exhaustive()
    return failureReported
  }
  const storage = createReportingLocalStorage(
    reportFailure,
    () => {
      // Clear only after a successful durable write; a quota failure must remain retryable.
      dirty.clear()
      edited.clear()
      if (saved) {
        startupReadFailed = false
        canonicalPresent = true
        observed = saved
        storeApi?.dispatch(syncRendererPreferences(saved))
      }
    },
    () => {
      readFailed = true
      // hydrationComplete is boolean.
      match(hydrationComplete)
        .with(false, () => {
          startupReadFailed = true
        })
        .with(true, () => undefined)
        .exhaustive()
    },
  )

  /** Reads rollback seeds for hydration or recovery after an uncertain startup read.
   * Called only by the persistence adapter; components never read storage directly.
   * @example const legacy = readLegacyPreferences()
   */
  function readLegacyPreferences() {
    return {
      markdownPreviewMode: storage.getItem(MARKDOWN_PREVIEW_MODE_KEY),
      lastSeenVersion: storage.getItem(RELEASE_NOTES_LAST_SEEN_VERSION_KEY),
    }
  }

  /** Recovers an authoritative baseline before an edit or locked save after startup denial.
   * @example const baseline = readBaseline(raw)
   */
  function readBaseline(raw: string | null): Preferences | null {
    const persisted = parsePreferences(raw)
    // persisted is Preferences | null, raw is string | null, startupReadFailed is boolean.
    return match([persisted, raw, startupReadFailed])
      .with(
        [P.nonNullable, P._, P._],
        [null, P.nonNullable, P._],
        [null, null, false],
        () => persisted,
      )
      .with([null, null, true], () =>
        normalizePreferences(readLegacyPreferences()),
      )
      .exhaustive()
  }

  /** Discards pre-clear intent when a previously present key disappears before its event arrives.
   * Called during local edits or locked saves; first-time legacy migration remains eligible.
   * @example adoptRemoteClear()
   */
  function adoptRemoteClear(): void {
    dirty.clear()
    edited.clear()
    canonicalPresent = false
    startupReadFailed = false
    observed = normalizePreferences(null)
    storeApi?.dispatch(syncRendererPreferences(observed))
  }

  const persistence = createStorageMiddleware<S>({
    rootReducer,
    key: RENDERER_PREFERENCES_STORAGE_KEY,
    slices: ['rendererPreferences'],
    version: 1,
    storage: {
      getItem: (key) => {
        readFailed = false
        const raw = storage.getItem(key)
        // Denial is not proof of absence, so retained legacy values cannot replace an unreadable canonical key.
        if (readFailed) {
          observed = normalizePreferences(null)
          return serializePreferences(observed)
        }
        // raw is string | null.
        return match(raw)
          .with(P.nonNullable, (raw) => {
            startupReadFailed = false
            canonicalPresent = true
            const preferences = parsePreferences(raw)
            observed = normalizePreferences(preferences)
            // Invalid dedicated storage uses defaults without deleting the original bytes.
            return serializePreferences(observed)
          })
          .with(null, () => {
            const legacy = readLegacyPreferences()
            const legacyMode = legacy.markdownPreviewMode
            const legacyVersion = legacy.lastSeenVersion
            if (legacyMode === 'code' || legacyMode === 'reading')
              dirty.add('markdownPreviewMode')
            // legacyVersion is string | null.
            match(legacyVersion)
              .with(null, '', () => undefined)
              .with(P.string, () => {
                dirty.add('lastSeenVersion')
              })
              .exhaustive()
            observed = normalizePreferences({
              markdownPreviewMode: legacyMode,
              lastSeenVersion: legacyVersion,
            })
            return serializePreferences(observed)
          })
          .exhaustive()
      },
      setItem: async (key) => {
        // The library also saves after remote syncs and failed-write retries; unchanged windows must never write stale choices.
        if (dirty.size === 0 || !storeApi) return
        // Serialize the full read/merge/write transaction across Chromium renderer processes.
        // Async so a throw (failed read or write) rejects the request and frees the lock; Node 24/26 keep it after a sync throw.
        await navigator.locks.request(key, async () => {
          if (dirty.size === 0 || !storeApi) return
          readFailed = false
          const raw = storage.getItem(key)
          // An unreadable key is not a remote deletion; retry without risking sibling fields.
          if (readFailed)
            throw new Error('Cannot read renderer preferences before saving')
          // Initial legacy absence is a migration seed; a later deletion cancels pending saves.
          if (raw === null && canonicalPresent) {
            adoptRemoteClear()
            return
          }
          const persisted = readBaseline(raw)
          if (readFailed)
            throw new Error('Cannot read legacy preferences before saving')
          const latest = persisted ?? observed
          // A remote write can finish before its storage event reaches this renderer.
          for (const name of PREFERENCE_NAMES) {
            if (latest[name] !== observed[name]) dirty.delete(name)
          }
          const local = storeApi.getState().rendererPreferences
          // A queued legacy import, which no edit made, yields to canonical values created by another window.
          saved = mapPreferences((name) =>
            dirty.has(name) && (edited.has(name) || persisted === null)
              ? local[name]
              : latest[name],
          )
          storage.setItem(key, serializePreferences(saved))
        })
      },
      removeItem: storage.removeItem,
    },
    merge: (persisted, current) => {
      const stored = normalizePreferences(persisted.rendererPreferences)
      return {
        ...current,
        rendererPreferences: {
          // Preserve any action made before asynchronous hydration settles.
          ...mapPreferences((name) =>
            edited.has(name) ? current.rendererPreferences[name] : stored[name],
          ),
          hydrated: false,
        },
      }
    },
    onHydrationComplete: () => {
      hydrationComplete = true
      storeApi?.dispatch(rendererPreferencesHydrated())
    },
    onError: (error, operation) => {
      // Lock failures leave local edits pending, with the same visible warning as a failed write.
      if (operation === 'save') reportFailure(error)
    },
  })

  const middleware: Middleware<object, S> = (api) => {
    storeApi = api
    const bind = persistence.middleware(api)
    return (next) => {
      const handle = bind(next)
      return (action) => {
        const field = PREFERENCE_NAMES.find((name) =>
          PREFERENCE_FIELDS[name].isEdit(action),
        )
        // field is PreferenceName | undefined.
        match(field)
          .with(
            'skillsViewMode',
            'markdownPreviewMode',
            'lastSeenVersion',
            'inspectorOpen',
            'inspectorWidthPx',
            'sidebarWidthPx',
            (field) => {
              const unknownReleaseHistory =
                field === 'lastSeenVersion' &&
                startupReadFailed &&
                api.getState().rendererPreferences.lastSeenVersion === null
              // Remember the durable value at edit time so only later remote writes supersede this intent.
              readFailed = false
              const raw = storage.getItem(RENDERER_PREFERENCES_STORAGE_KEY)
              if (!readFailed) {
                // raw is string | null, canonicalPresent is boolean.
                match([raw, canonicalPresent])
                  .with([null, true], () => {
                    adoptRemoteClear()
                  })
                  .with([P.nonNullable, P._], [null, false], () => undefined)
                  .exhaustive()
                canonicalPresent = raw !== null
                const persisted = readBaseline(raw)
                if (!readFailed && persisted)
                  observed = { ...observed, [field]: persisted[field] }
              }
              // A silent first-install claim cannot replace history that was never successfully read.
              // unknownReleaseHistory is boolean.
              match(unknownReleaseHistory)
                .with(false, () => {
                  dirty.add(field)
                })
                .with(true, () => undefined)
                .exhaustive()
              edited.add(field)
            },
          )
          .with(undefined, () => undefined)
          .exhaustive()
        return handle(action)
      }
    }
  }

  /** Adopts storage changes for the entire store lifetime, including while no preview is mounted.
   * @example const dispose = persistence.subscribeToStorage(window)
   */
  function subscribeToStorage(target: Window): () => void {
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== RENDERER_PREFERENCES_STORAGE_KEY)
        return
      if (
        event.storageArea !== null &&
        event.storageArea !== target.localStorage
      )
        return
      // Notifications are queued across processes: an older event must not undo a newer durable save.
      readFailed = false
      const current = storage.getItem(RENDERER_PREFERENCES_STORAGE_KEY)
      if (readFailed || current !== event.newValue) return
      // event.newValue is string | null.
      const preferences = match(event.newValue)
        .with(null, () => normalizePreferences(null))
        .with(P.nonNullable, (newValue) => parsePreferences(newValue, true))
        .exhaustive()
      // preferences is Preferences | null.
      return match(preferences)
        .with(null, () => undefined)
        .with(P.nonNullable, (preferences) => {
          startupReadFailed = false
          const canonicalWasPresent = canonicalPresent
          canonicalPresent = event.newValue !== null
          // Remote changes win for that field; unrelated unsaved local edits must survive.
          for (const field of PREFERENCE_NAMES) {
            // A clear already observed by a new local action cannot cancel that newer intent.
            if (
              !edited.has(field) ||
              (event.newValue === null && canonicalWasPresent) ||
              preferences[field] !== observed[field]
            )
              dirty.delete(field)
            edited.add(field)
          }
          observed = preferences
          const local = storeApi?.getState().rendererPreferences
          storeApi?.dispatch(
            syncRendererPreferences(
              mapPreferences((name) =>
                dirty.has(name) && local ? local[name] : preferences[name],
              ),
            ),
          )
        })
        .exhaustive()
    }
    target.addEventListener('storage', onStorage)
    return (): void => target.removeEventListener('storage', onStorage)
  }

  return { ...persistence, middleware, subscribeToStorage }
}
