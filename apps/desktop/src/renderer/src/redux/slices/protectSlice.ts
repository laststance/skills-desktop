import type { PayloadAction } from '@reduxjs/toolkit'
import { createSlice } from '@reduxjs/toolkit'

import type { FilesystemEntryIdentity, SkillName } from '@/shared/types'

/**
 * A skill that an older version of the app kept as protected.
 * @example { name: 'task', identity: { dev: 16777233, ino: 12345 } }
 */
export interface ProtectedSkill {
  /** Name the skill had on its card. */
  name: SkillName
  /** Folder behind the name. The upgrade uses it to find a skill that was renamed since. */
  identity?: Pick<FilesystemEntryIdentity, 'dev' | 'ino'>
}

/**
 * Names still waiting for the upgrade. Protect used to be only this list in
 * `localStorage`, and nothing on the disk was protected. Now the main process owns it, `protectionSlice` mirrors
 * it, and this slice only holds what `protection:adoptSaved` has not settled yet.
 */
interface ProtectState {
  items: ProtectedSkill[]
}

const initialState: ProtectState = {
  items: [],
}

const protectSlice = createSlice({
  name: 'protect',
  initialState,
  reducers: {
    /**
     * Forget names that the main process has settled.
     * @param action.payload - Names with an outcome other than `waiting`.
     * @example dispatch(forgetSavedProtection(['task']))
     */
    forgetSavedProtection: (state, action: PayloadAction<SkillName[]>) => {
      const settled = new Set(action.payload)
      state.items = state.items.filter(({ name }) => !settled.has(name))
    },
  },
})

export const { forgetSavedProtection } = protectSlice.actions

export default protectSlice.reducer
