import { checkProtection } from '@/renderer/src/redux/slices/protectionSlice'
import { fetchSkills } from '@/renderer/src/redux/slices/skillsSlice'
import {
  toBackupVersionId,
  toProtectionRecordId,
  type ProtectionStatus,
} from '@/shared/protection'
import { toIsoTimestamp, type Skill } from '@/shared/types'

/** The parts of a test store that the helpers use. */
interface ProtectionTestStore {
  dispatch: (action: { type: string }) => unknown
  getState: () => {
    skills: { items: Skill[] }
    protection: { records: ProtectionStatus[] }
  }
}

/**
 * Build a record as `protection:check` answers it.
 * @param skill - Skill whose own folder is protected.
 * @param overrides - Fields the test is about.
 * @returns A protected folder with one backup.
 * @example createProtectionStatus(skill, { state: 'missing' })
 */
export function createProtectionStatus(
  skill: Pick<Skill, 'name' | 'path'>,
  overrides: Partial<ProtectionStatus> = {},
): ProtectionStatus {
  return {
    id: toProtectionRecordId(`${skill.name}-1f2e3d4c`),
    skillName: skill.name,
    path: skill.path,
    scanPaths: [skill.path],
    state: 'protected',
    checkedAt: toIsoTimestamp('2026-12-29T12:00:00.000Z'),
    versions: [
      {
        id: toBackupVersionId('1798545600000-aaaaaaaa'),
        savedAt: toIsoTimestamp('2026-12-29T11:00:00.000Z'),
        isFirst: true,
      },
    ],
    waitingLinks: [],
    ...overrides,
  }
}

/**
 * Put records into a test store, as a finished check does.
 * @param store - Store with the `protection` slice.
 * @param records - Records that replace the ones in the store.
 * @example setProtectionRecords(store, []) // nothing is protected any more
 */
export function setProtectionRecords(
  store: Pick<ProtectionTestStore, 'dispatch'>,
  records: ProtectionStatus[],
): void {
  store.dispatch(
    checkProtection.fulfilled(
      { records, unreadableRecords: [] },
      'protection-request',
    ),
  )
}

/**
 * Mark skills as protected in a test store. A skill that is not in the list yet is
 * added, because the slice joins records with scanned folders.
 * @param store - Store with the `skills` and `protection` slices.
 * @param skills - Skills to protect, next to those protected before.
 * @example protectSkills(store, skill)
 */
export function protectSkills(
  store: ProtectionTestStore,
  ...skills: Skill[]
): void {
  const { skills: list, protection } = store.getState()
  const added = skills.filter(
    ({ name }) => !list.items.some((item) => item.name === name),
  )
  if (added.length > 0) {
    store.dispatch(
      fetchSkills.fulfilled([...list.items, ...added], 'skills-request'),
    )
  }
  setProtectionRecords(store, [
    ...protection.records,
    ...skills.map((skill) => createProtectionStatus(skill)),
  ])
}
