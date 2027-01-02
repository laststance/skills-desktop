import type { PayloadAction } from '@reduxjs/toolkit'
import { createAsyncThunk, createSelector, createSlice } from '@reduxjs/toolkit'
import { match, P } from 'ts-pattern'

import type { RootState } from '@/renderer/src/redux/store'
import type {
  AdoptSavedProtectionItem,
  ProtectionRecordId,
  ProtectionStatus,
  UnreadableProtectionRecord,
} from '@/shared/protection'
import type {
  AbsolutePath,
  Agent,
  Skill,
  SkillName,
  SymlinkInfo,
} from '@/shared/types'

import { forgetSavedProtection } from './protectSlice'
import { selectSkillsItems } from './skillsSlice'

/**
 * What the Protect dialogs are about.
 * - `skill`: a card, with all its folders.
 * - `record`: a protected folder without a card.
 * - `delete-backups`: the confirmation before backups are deleted for good.
 */
export type ProtectDialogTarget =
  | { kind: 'skill'; name: SkillName }
  | { kind: 'record'; id: ProtectionRecordId }
  | { kind: 'delete-backups'; id: ProtectionRecordId }

/**
 * Mirror of the last `protection:check`. Never persisted: only the disk knows
 * whether a folder is protected right now.
 */
interface ProtectionState {
  records: ProtectionStatus[]
  unreadableRecords: UnreadableProtectionRecord[]
  dialogTarget: ProtectDialogTarget | null
  /** Outcome of the upgrade, shown until the user closes the notice. */
  upgradeItems: AdoptSavedProtectionItem[]
}

const initialState: ProtectionState = {
  records: [],
  unreadableRecords: [],
  dialogTarget: null,
  upgradeItems: [],
}

/**
 * Ask the main process for the state of every protected folder. It also saves new
 * versions, so launch, every refresh and a window focus dispatch it.
 * @example await dispatch(checkProtection())
 */
export const checkProtection = createAsyncThunk('protection/check', async () =>
  window.electron.protection.check(),
)

/**
 * Hand names that an older version saved to the main process, once per launch.
 * Names of a folder that cannot be read right now stay for the next launch.
 * @example await dispatch(adoptSavedProtection())
 */
export const adoptSavedProtection = createAsyncThunk<
  AdoptSavedProtectionItem[],
  void,
  { state: Pick<RootState, 'protect'> }
>(
  'protection/adoptSaved',
  async (_, { dispatch, getState }) => {
    const skills = getState().protect.items.map(({ name, identity }) => ({
      name,
      // `localStorage` can hold anything, and one bad number would refuse them all.
      ...(identity &&
      Number.isSafeInteger(identity.dev) &&
      Number.isSafeInteger(identity.ino) &&
      identity.ino > 0
        ? { folder: { dev: identity.dev, ino: identity.ino } }
        : {}),
    }))
    const { items } = await window.electron.protection.adoptSaved({ skills })
    // One saved name can stand for two skills, and it stays while one of them waits.
    const waiting = new Set(
      items
        .filter(({ outcome }) => outcome === 'waiting')
        .map(({ name }) => name),
    )
    dispatch(
      forgetSavedProtection(
        items.map(({ name }) => name).filter((name) => !waiting.has(name)),
      ),
    )
    return items
  },
  { condition: (_, { getState }) => getState().protect.items.length > 0 },
)

const protectionSlice = createSlice({
  name: 'protection',
  initialState,
  reducers: {
    /** Open a Protect dialog, or switch from one to another. */
    openProtectDialog: (state, action: PayloadAction<ProtectDialogTarget>) => {
      state.dialogTarget = action.payload
    },
    closeProtectDialog: (state) => {
      state.dialogTarget = null
    },
    /** Close the notice about the upgrade. */
    dismissUpgradeNotice: (state) => {
      state.upgradeItems = []
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(checkProtection.fulfilled, (state, action) => {
        state.records = action.payload.records
        state.unreadableRecords = action.payload.unreadableRecords
      })
      .addCase(adoptSavedProtection.fulfilled, (state, action) => {
        state.upgradeItems = action.payload
      })
  },
})

export const { openProtectDialog, closeProtectDialog, dismissUpgradeNotice } =
  protectionSlice.actions

/** One folder of a skill, with its record when it is protected. */
export interface ProtectionFolder {
  path: AbsolutePath
  record: ProtectionStatus | null
}

/** What a card, the tree and the dialog show for one skill. */
export interface SkillProtection {
  state: 'unprotected' | 'protected' | 'partly-protected' | 'needs-repair'
  /** Every folder Protect covers or can cover, the shared one first. */
  folders: ProtectionFolder[]
}

/** Minimal state, so slice tests need no full store. */
type ProtectionSelectorState = Pick<RootState, 'protection' | 'skills'>

export const selectProtectionRecords = (
  state: Pick<RootState, 'protection'>,
): ProtectionStatus[] => state.protection.records

/**
 * List the folders of a row: its own path and the real folders in agent folders.
 * @example getFolderPaths(skill) // => ['/Users/me/.agents/skills/rex']
 */
function getFolderPaths(skill: Skill): AbsolutePath[] {
  return [
    skill.path,
    ...skill.symlinks
      .filter(({ isLocal }) => isLocal)
      .map(({ linkPath }) => linkPath),
  ]
}

/**
 * Join one row with the records of its folders.
 * @returns null when Protect has nothing to offer for this row.
 */
function getSkillProtection(
  skill: Skill,
  recordByPath: ReadonlyMap<AbsolutePath, ProtectionStatus>,
): SkillProtection | null {
  const protectable = skill.protectableFolders ?? []
  const folders: ProtectionFolder[] = []
  for (const path of new Set([...protectable, ...getFolderPaths(skill)])) {
    const record = recordByPath.get(path) ?? null
    // Two paths can lead to one folder, and then it is listed once.
    const isListed =
      record !== null && folders.some((folder) => folder.record === record)
    if (isListed || (record === null && !protectable.includes(path))) continue
    folders.push({ path, record })
  }
  // folders is ProtectionFolder[].
  return match(folders)
    .with([], () => null)
    .with([P._, ...P.array()], () => ({
      state: getSkillState(folders),
      folders,
    }))
    .exhaustive()
}

/** Sum up the folders of one skill. The worst news wins. */
function getSkillState(
  folders: readonly ProtectionFolder[],
): SkillProtection['state'] {
  if (folders.every(({ record }) => record === null)) return 'unprotected'
  if (folders.some(({ record }) => record?.state === 'needs-repair')) {
    return 'needs-repair'
  }
  return folders.every(({ record }) => record !== null)
    ? 'protected'
    : 'partly-protected'
}

/**
 * Protection of every skill that has a folder for it, by skill name. A skill that
 * is not in the map gets no Protect control.
 * @example selectProtectionByName(state).get('rex')?.state // => 'protected'
 */
export const selectProtectionByName = createSelector(
  [selectSkillsItems, selectProtectionRecords],
  (skills, records): ReadonlyMap<SkillName, SkillProtection> => {
    // A folder at the path of a missing one is another folder.
    const recordByPath = new Map(
      records
        .filter(({ state }) => state !== 'missing')
        .flatMap((record) =>
          record.scanPaths.map((path) => [path, record] as const),
        ),
    )
    const protectionByName = new Map<SkillName, SkillProtection>()
    for (const skill of skills) {
      const protection = getSkillProtection(skill, recordByPath)
      // protection is SkillProtection | null.
      match(protection)
        .with(P.nonNullable, (protection) => {
          protectionByName.set(skill.name, protection)
        })
        .with(null, () => undefined)
        .exhaustive()
    }
    return protectionByName
  },
)

/**
 * Names that bulk actions, Delete and Unlink skip: every skill with at least one
 * protected folder, also when that folder needs repair.
 * @example selectProtectedNamesSet(state).has('rex')
 */
export const selectProtectedNamesSet = createSelector(
  [selectProtectionByName],
  (protectionByName): ReadonlySet<SkillName> =>
    new Set(
      [...protectionByName]
        .filter(([, { state }]) => state !== 'unprotected')
        .map(([name]) => name),
    ),
)

/**
 * Check if a skill is protected by name.
 * @param name - Skill name to check
 * @returns boolean
 * @example
 * const isProtected = useAppSelector((state) => selectIsProtected(state, 'task'))
 */
export const selectIsProtected = (
  state: ProtectionSelectorState,
  name: SkillName,
): boolean => selectProtectedNamesSet(state).has(name)

/**
 * Records the user cannot reach through a card: the folder is missing, or the scan
 * drops it because its `SKILL.md` is gone. The notices above the list show them.
 * @example const records = useAppSelector(selectRecordsWithoutCard)
 */
export const selectRecordsWithoutCard = createSelector(
  [
    selectProtectionRecords,
    selectProtectionByName,
    // Before the first scan, and after a failed one, no skill has a card.
    (state: ProtectionSelectorState) =>
      state.skills.error === null &&
      !(state.skills.loading && state.skills.items.length === 0),
  ],
  (records, protectionByName, isListKnown) => {
    const withCard = new Set(
      [...protectionByName.values()].flatMap(({ folders }) =>
        folders.map(({ record }) => record),
      ),
    )
    return records.filter(
      (record) =>
        record.state === 'missing' || (isListKnown && !withCard.has(record)),
    )
  },
)

/**
 * Tell whether deleting an agent folder leaves this slot behind. Mirrors the guard
 * of the main process, so the count in the dialog is the count that stays.
 */
function isGuardedSlot(
  slot: SymlinkInfo,
  records: readonly ProtectionStatus[],
): boolean {
  // A broken link is counted by the record that it waits for.
  // slot.status is 'valid' | 'broken' | 'inaccessible'.
  return match(slot.status)
    .with('broken', () => false)
    .with('valid', 'inaccessible', () => {
      // slot.isLocal is boolean.
      const folder = match(slot.isLocal)
        .with(true, () => slot.linkPath)
        .with(false, () => slot.targetPath)
        .exhaustive()
      return records.some(
        ({ state, scanPaths }) =>
          folder !== undefined &&
          state !== 'missing' &&
          scanPaths.includes(folder),
      )
    })
    .exhaustive()
}

/**
 * List what stays when the user deletes one agent folder: protected folders in it,
 * links to protected folders, and links that wait for a missing one.
 * @param state - Current Redux state with the scan and the records.
 * @param agent - Agent whose skills folder is about to be deleted.
 * @returns Paths of the slots that stay.
 * @example collectProtectedAgentSlotPaths(state, cursorAgent)
 */
export function collectProtectedAgentSlotPaths(
  state: ProtectionSelectorState,
  agent: Pick<Agent, 'id' | 'path'>,
): AbsolutePath[] {
  const records = selectProtectionRecords(state)
  const slots = selectSkillsItems(state)
    .flatMap(({ symlinks }) => symlinks)
    .filter((slot) => slot.agentId === agent.id && isGuardedSlot(slot, records))
    .map(({ linkPath }) => linkPath)
  const waiting = records
    .flatMap(({ waitingLinks }) => waitingLinks)
    .filter((linkPath) => linkPath.startsWith(`${agent.path}/`))
  return [...slots, ...waiting]
}

export default protectionSlice.reducer
