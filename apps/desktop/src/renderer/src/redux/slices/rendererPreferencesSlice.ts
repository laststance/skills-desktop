import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

/** Durable renderer choices; {@link rendererPreferencesHydrated} gates startup cues. */
export interface RendererPreferencesState {
  skillsViewMode: 'list' | 'tree'
  markdownPreviewMode: 'code' | 'reading'
  lastSeenVersion: string | null
  /** False hides the right pane; a selected skill then shows in a modal. */
  inspectorOpen: boolean
  /** Width the user gave the Inspector; null keeps it at half of the space. */
  inspectorWidthPx: number | null
  /** Width the user gave the sidebar; null is the default width. */
  sidebarWidthPx: number | null
  /** Runtime readiness, never trusted or written by the storage adapter. */
  hydrated: boolean
}

const initialState: RendererPreferencesState = {
  skillsViewMode: 'list',
  markdownPreviewMode: 'code',
  lastSeenVersion: null,
  inspectorOpen: true,
  inspectorWidthPx: null,
  sidebarWidthPx: null,
  hydrated: false,
}

const rendererPreferencesSlice = createSlice({
  name: 'rendererPreferences',
  initialState,
  reducers: {
    /** Remembers the central Installed presentation without changing navigation.
     * @example dispatch(setSkillsViewMode('tree'))
     */
    setSkillsViewMode: (
      state,
      action: PayloadAction<RendererPreferencesState['skillsViewMode']>,
    ) => {
      state.skillsViewMode = action.payload
    },
    /** Records the mode selected by {@link FileContent}, shared by every preview surface.
     * @example dispatch(setMarkdownPreviewMode('reading'))
     */
    setMarkdownPreviewMode: (
      state,
      action: PayloadAction<RendererPreferencesState['markdownPreviewMode']>,
    ) => {
      state.markdownPreviewMode = action.payload
    },
    /** Claims the release cue before {@link useReleaseNotesToast} publishes it, preventing remount duplicates.
     * @example dispatch(markReleaseNotesSeen('0.33.0'))
     */
    markReleaseNotesSeen: (state, action: PayloadAction<string>) => {
      state.lastSeenVersion = action.payload
    },
    /** Shows or hides the Inspector. Hiding also ends the inspection, in {@link skillsSlice}.
     * @example dispatch(setInspectorOpen(false))
     */
    setInspectorOpen: (state, action: PayloadAction<boolean>) => {
      state.inspectorOpen = action.payload
    },
    /** Remembers the width once the user lets go of the separator.
     * @example dispatch(setInspectorWidthPx(400))
     */
    setInspectorWidthPx: (state, action: PayloadAction<number>) => {
      state.inspectorWidthPx = action.payload
    },
    /** Remembers the sidebar width once the user lets go of its edge; null resets it.
     * @example dispatch(setSidebarWidthPx(330))
     */
    setSidebarWidthPx: (state, action: PayloadAction<number | null>) => {
      state.sidebarWidthPx = action.payload
    },
    /** Adopts validated storage events without marking remote preferences for another write.
     * @example dispatch(syncRendererPreferences(savedPreferences))
     */
    syncRendererPreferences: (
      state,
      action: PayloadAction<Omit<RendererPreferencesState, 'hydrated'>>,
    ) => {
      Object.assign(state, action.payload)
    },
    /** Releases startup consumers after the persistence factory finishes loading, including an empty install.
     * @example dispatch(rendererPreferencesHydrated())
     */
    rendererPreferencesHydrated: (state) => {
      state.hydrated = true
    },
  },
})

export const {
  setSkillsViewMode,
  setMarkdownPreviewMode,
  markReleaseNotesSeen,
  setInspectorOpen,
  setInspectorWidthPx,
  setSidebarWidthPx,
  syncRendererPreferences,
  rendererPreferencesHydrated,
} = rendererPreferencesSlice.actions

export default rendererPreferencesSlice.reducer

/** Supplies {@link FileContent} with the session choice even while storage rejects writes.
 * @example const mode = useAppSelector(selectMarkdownPreviewMode)
 */
export const selectMarkdownPreviewMode = (state: {
  rendererPreferences: RendererPreferencesState
}): RendererPreferencesState['markdownPreviewMode'] =>
  state.rendererPreferences.markdownPreviewMode

/** Tells the layout whether the right pane is shown.
 * @example const isInspectorOpen = useAppSelector(selectIsInspectorOpen)
 */
export const selectIsInspectorOpen = (state: {
  rendererPreferences: RendererPreferencesState
}): boolean => state.rendererPreferences.inspectorOpen
