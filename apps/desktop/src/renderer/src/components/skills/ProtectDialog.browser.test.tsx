import { combineReducers, configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import '@/renderer/src/styles/globals.css'
import agentsReducer from '@/renderer/src/redux/slices/agentsSlice'
import protectionReducer, {
  adoptSavedProtection,
  checkProtection,
  openProtectDialog,
} from '@/renderer/src/redux/slices/protectionSlice'
import protectReducer from '@/renderer/src/redux/slices/protectSlice'
import skillLockReducer from '@/renderer/src/redux/slices/skillLockSlice'
import skillsReducer, {
  fetchSkills,
} from '@/renderer/src/redux/slices/skillsSlice'
import uiReducer from '@/renderer/src/redux/slices/uiSlice'
import { paintPage, readContrast } from '@/renderer/src/test-utils/contrast'
import {
  createProtectionStatus,
  setProtectionRecords,
} from '@/renderer/src/test-utils/protection'
import {
  toBackupVersionId,
  toProtectionRecordId,
  type BackupVersion,
  type ProtectionStatus,
} from '@/shared/protection'
import {
  toAbsolutePath,
  toIsoTimestamp,
  toSkillName,
  toSymlinkCount,
  type Skill,
} from '@/shared/types'

import { ProtectDialog } from './ProtectDialog'
import { ProtectionNotices } from './ProtectionNotices'

const toastSuccess = vi.hoisted(() => vi.fn())
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({
  toast: { success: toastSuccess, error: toastError },
}))

const protection = {
  check: vi.fn(),
  protect: vi.fn(),
  repair: vi.fn(),
  restore: vi.fn(),
  unprotect: vi.fn(),
  deleteBackups: vi.fn(),
  adoptSaved: vi.fn(),
}
const getAllSkills = vi.fn()
const revealInFinder = vi.fn()

const SHARED_REX = toAbsolutePath('/Users/me/.agents/skills/rex')
const CLAUDE_REX = toAbsolutePath('/Users/me/.claude/skills/rex')

const rex: Skill = {
  name: toSkillName('rex'),
  description: '',
  path: SHARED_REX,
  symlinkCount: toSymlinkCount(0),
  symlinks: [],
  isSource: true,
  isOrphan: false,
  protectableFolders: [SHARED_REX],
}

/** Three saved versions, newest first. */
const versions: BackupVersion[] = [
  {
    id: toBackupVersionId('1798545900000-cccccccc'),
    savedAt: toIsoTimestamp('2026-12-29T03:00:00.000Z'),
    isFirst: false,
  },
  {
    id: toBackupVersionId('1798545800000-bbbbbbbb'),
    savedAt: toIsoTimestamp('2026-12-28T02:00:00.000Z'),
    isFirst: false,
  },
  {
    id: toBackupVersionId('1798545600000-aaaaaaaa'),
    savedAt: toIsoTimestamp('2026-12-27T01:00:00.000Z'),
    isFirst: true,
  },
]

/** Render the notices and the dialog against real slices. */
async function renderProtect(options: {
  skills?: Skill[]
  records?: ProtectionStatus[]
}) {
  const { skills = [rex], records = [] } = options
  const store = configureStore({
    reducer: combineReducers({
      agents: agentsReducer,
      protect: protectReducer,
      protection: protectionReducer,
      skillLock: skillLockReducer,
      skills: skillsReducer,
      ui: uiReducer,
    }),
  })
  getAllSkills.mockResolvedValue(skills)
  protection.check.mockResolvedValue({ records, unreadableRecords: [] })
  store.dispatch(fetchSkills.fulfilled(skills, 'skills-request'))
  setProtectionRecords(store, records)
  const screen = await render(
    <Provider store={store}>
      <main id="main-content" tabIndex={-1}>
        <ProtectionNotices />
        <ProtectDialog />
      </main>
    </Provider>,
  )
  return {
    screen,
    store,
    openSkill: () =>
      store.dispatch(openProtectDialog({ kind: 'skill', name: rex.name })),
  }
}

beforeEach(async () => {
  // As wide as the usual pane; a narrow one hides a button of the notices.
  await page.viewport(1200, 800)
  vi.stubGlobal('electron', {
    protection,
    folder: { revealInFinder },
    skills: {
      getAll: getAllSkills,
      scanStaleLockEntries: vi.fn(async () => ({ status: 'unavailable' })),
    },
    agents: { getAll: vi.fn(async () => []) },
    source: { getStats: vi.fn(async () => null) },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const mock of Object.values(protection)) mock.mockReset()
  toastSuccess.mockReset()
  toastError.mockReset()
  revealInFinder.mockReset()
})

describe('a skill that is not protected', () => {
  test('explains what Protect does, what it does not stop, and which folder it covers', async () => {
    // Arrange
    const { screen, openSkill } = await renderProtect({})

    // Act
    openSkill()

    // Assert
    const dialog = screen.getByRole('dialog', { name: 'Protect rex?' })
    await expect.element(dialog).toBeVisible()
    await expect
      .element(dialog)
      .toMatchTextContent(
        'Blocks deletion, also from Terminal and AI agents. Finder asks for your password first.',
      )
    await expect
      .element(dialog)
      .toMatchTextContent(
        'Keeps backups on this Mac: the first version and the 5 newest ones',
      )
    await expect
      .element(dialog)
      .toMatchTextContent(
        'You can still edit its files. To add, rename or remove a file, unprotect the skill first.',
      )
    await expect
      .element(dialog)
      .toMatchTextContent(
        'It does not stop sudo, a program that changes the folder permissions first, or moving the whole skills folder away.',
      )
    await expect.element(screen.getByText(SHARED_REX)).toBeVisible()
  })

  test('protects every folder of the skill and closes only when the list knows it', async () => {
    // Arrange
    const twoFolders = { ...rex, protectableFolders: [SHARED_REX, CLAUDE_REX] }
    const { screen, store, openSkill } = await renderProtect({
      skills: [twoFolders],
    })
    protection.protect.mockResolvedValue({
      items: [{ path: SHARED_REX }, { path: CLAUDE_REX }],
    })
    let finishCheck = (): void => undefined
    protection.check.mockReturnValue(
      new Promise((resolve) => {
        finishCheck = (): void =>
          resolve({
            records: [createProtectionStatus(rex)],
            unreadableRecords: [],
          })
      }),
    )
    openSkill()

    // Act
    await screen.getByRole('button', { name: 'Protect', exact: true }).click()

    // Assert — still open and busy while the state is read again
    expect(protection.protect).toHaveBeenCalledExactlyOnceWith({
      paths: [SHARED_REX, CLAUDE_REX],
    })
    await expect.element(screen.getByText('Protecting…')).toBeVisible()
    await userEvent.keyboard('{Escape}')
    expect(store.getState().protection.dialogTarget).not.toBeNull()
    finishCheck()
    await expect.poll(() => store.getState().protection.dialogTarget).toBeNull()
    expect(toastSuccess).toHaveBeenCalledWith('rex is protected', {
      description: undefined,
    })
  })

  test('stays open and shows the reason next to the folder that was refused', async () => {
    // Arrange
    const twoFolders = { ...rex, protectableFolders: [SHARED_REX, CLAUDE_REX] }
    const { screen, openSkill } = await renderProtect({ skills: [twoFolders] })
    protection.protect.mockResolvedValue({
      items: [
        { path: SHARED_REX },
        { path: CLAUDE_REX, error: 'This folder holds a .git folder.' },
      ],
    })
    protection.check.mockResolvedValue({
      records: [createProtectionStatus(rex)],
      unreadableRecords: [],
    })
    openSkill()

    // Act
    await screen.getByRole('button', { name: 'Protect', exact: true }).click()

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: 'rex is protected in part' }))
      .toBeVisible()
    const refused = screen.getByRole('region', { name: CLAUDE_REX })
    await expect
      .element(refused.getByRole('alert'))
      .toMatchTextContent('This folder holds a .git folder.')
    await expect.element(refused.getByText('Not protected')).toBeVisible()
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  test('becomes usable again when the call itself breaks', async () => {
    // Arrange
    const { screen, openSkill } = await renderProtect({})
    protection.protect.mockRejectedValue(new Error('IPC validation failed'))
    openSkill()

    // Act
    await screen.getByRole('button', { name: 'Protect', exact: true }).click()

    // Assert
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent('IPC validation failed')
    await expect
      .element(screen.getByRole('button', { name: 'Protect', exact: true }))
      .toBeEnabled()
  })
})

describe('a protected skill', () => {
  test('shows an error next to the folder whose button was pressed', async () => {
    // Arrange
    const twoFolders = { ...rex, protectableFolders: [SHARED_REX, CLAUDE_REX] }
    const { screen, openSkill } = await renderProtect({
      skills: [twoFolders],
      records: [
        createProtectionStatus(rex),
        createProtectionStatus(rex, {
          id: toProtectionRecordId('rex-2a2a2a2a'),
          path: CLAUDE_REX,
          scanPaths: [CLAUDE_REX],
        }),
      ],
    })
    protection.unprotect.mockRejectedValue(new Error('The call broke'))
    openSkill()
    const second = screen.getByRole('region', { name: CLAUDE_REX })

    // Act
    await second.getByRole('button', { name: 'Unprotect' }).click()

    // Assert
    await expect
      .element(second.getByRole('alert'))
      .toMatchTextContent('The call broke')
  })

  test('lists its backups and restores only after the user picked one', async () => {
    // Arrange
    const { screen, store, openSkill } = await renderProtect({
      records: [createProtectionStatus(rex, { versions })],
    })
    protection.restore.mockResolvedValue({ ok: true })
    openSkill()
    const restore = screen.getByRole('button', { name: 'Restore' })
    await expect.element(restore).toBeDisabled()
    const backups = screen.getByRole('radio')
    expect(backups.elements()).toHaveLength(3)
    await expect
      .element(screen.getByText('Current files', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('First version')).toBeVisible()

    // Act
    await backups.nth(2).click()
    await restore.click()

    // Assert
    expect(protection.restore).toHaveBeenCalledExactlyOnceWith({
      id: 'rex-1f2e3d4c',
      versionId: '1798545600000-aaaaaaaa',
    })
    await expect.poll(() => store.getState().protection.dialogTarget).toBeNull()
    expect(toastSuccess).toHaveBeenCalledWith('rex is restored', {
      description: undefined,
    })
  })

  test('leads to the files that a cut-off restore kept', async () => {
    // Arrange
    const rescuedPath = toAbsolutePath(
      '/home/me/userData/protected-skills/rex-1f2e3d4c/rescued',
    )
    revealInFinder.mockResolvedValue({ ok: true })
    const { screen, openSkill } = await renderProtect({
      records: [createProtectionStatus(rex, { rescuedPath })],
    })
    openSkill()

    // Act
    await screen.getByRole('button', { name: 'Reveal in Finder' }).click()

    // Assert
    await expect
      .element(screen.getByRole('dialog'))
      .toMatchTextContent(
        'A restore was cut off. Files that are in no backup were kept in their own folder.',
      )
    expect(revealInFinder).toHaveBeenCalledExactlyOnceWith(rescuedPath)
  })

  test('says when the last change is not in the backups', async () => {
    // Arrange
    const { screen, openSkill } = await renderProtect({
      records: [
        createProtectionStatus(rex, { saveError: 'ENOSPC: no space left' }),
      ],
    })

    // Act
    openSkill()

    // Assert
    await expect
      .element(
        screen.getByText(
          'The last change could not be saved as a backup: ENOSPC: no space left',
        ),
      )
      .toBeVisible()
    await expect
      .element(screen.getByText('Newest · First version'))
      .toBeVisible()
    expect(
      screen.getByText('Current files · First version').elements(),
    ).toHaveLength(0)
  })

  test('ends the protection with Unprotect and says how long the backups stay', async () => {
    // Arrange
    const { screen, openSkill } = await renderProtect({
      records: [createProtectionStatus(rex)],
    })
    protection.unprotect.mockResolvedValue({ ok: true })
    openSkill()

    // Act
    protection.check.mockResolvedValue({ records: [], unreadableRecords: [] })
    await screen.getByRole('button', { name: 'Unprotect' }).click()

    // Assert
    expect(protection.unprotect).toHaveBeenCalledExactlyOnceWith({
      id: 'rex-1f2e3d4c',
    })
    await expect
      .poll(() => toastSuccess.mock.calls)
      .toEqual([
        [
          'rex is no longer protected',
          {
            description:
              'Its backups are kept for 30 days. Protect it again to see them.',
          },
        ],
      ])
    // It must not turn into "Protect rex?" before it closes.
    expect(screen.getByRole('dialog').query()).toBeNull()
  })

  test('puts the focus back on the control that opened it', async () => {
    // Arrange
    const { screen, store, openSkill } = await renderProtect({
      records: [createProtectionStatus(rex)],
    })
    const opener = document.createElement('button')
    document.body.append(opener)
    onTestFinished(() => opener.remove())
    opener.focus()
    openSkill()

    // Act
    await screen.getByRole('button', { name: 'Done' }).click()

    // Assert
    await expect.poll(() => store.getState().protection.dialogTarget).toBeNull()
    await expect.poll(() => document.activeElement).toBe(opener)
  })
})

describe('a skill that needs repair', () => {
  test('says what is wrong and repairs it', async () => {
    // Arrange
    const { screen, openSkill } = await renderProtect({
      records: [createProtectionStatus(rex, { state: 'needs-repair' })],
    })
    protection.repair.mockResolvedValue({ ok: true })
    openSkill()
    await expect
      .element(screen.getByRole('dialog', { name: 'rex needs repair' }))
      .toMatchTextContent(
        'The folder permissions changed, or a restore did not finish.',
      )

    // Act
    await screen.getByRole('button', { name: 'Repair' }).click()

    // Assert
    expect(protection.repair).toHaveBeenCalledExactlyOnceWith({
      id: 'rex-1f2e3d4c',
    })
    await expect
      .poll(() => toastSuccess.mock.calls.at(0)?.at(0))
      .toBe('rex is protected again')
  })

  test('keeps the dialog open with the reason when Repair fails', async () => {
    // Arrange
    const { screen, openSkill } = await renderProtect({
      records: [
        createProtectionStatus(rex, { state: 'needs-repair', versions: [] }),
      ],
    })
    protection.repair.mockResolvedValue({
      ok: false,
      message: 'This folder is larger than 10 MB, the limit for backups.',
    })
    openSkill()
    await expect
      .element(
        screen.getByText('No complete backup yet. Press Repair to save one.'),
      )
      .toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Repair' }).click()

    // Assert
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent(
        'This folder is larger than 10 MB, the limit for backups.',
      )
  })
})

describe('a missing skill', () => {
  const missing = createProtectionStatus(rex, { state: 'missing', versions })

  test('has a notice above the list that offers the newest backup', async () => {
    // Arrange
    const { screen } = await renderProtect({ skills: [], records: [missing] })
    protection.restore.mockResolvedValue({ ok: true })

    // Act
    await screen.getByRole('button', { name: 'Restore rex…' }).click()
    await expect
      .element(screen.getByRole('dialog', { name: 'rex is missing' }))
      .toBeVisible()
    await screen.getByRole('button', { name: 'Restore', exact: true }).click()

    // Assert
    expect(protection.restore).toHaveBeenCalledExactlyOnceWith({
      id: 'rex-1f2e3d4c',
      versionId: '1798545900000-cccccccc',
    })
  })

  test('asks before Unprotect deletes the only copy', async () => {
    // Arrange
    const { screen, store } = await renderProtect({
      skills: [],
      records: [missing],
    })
    protection.deleteBackups.mockResolvedValue({ ok: true })
    await screen.getByRole('button', { name: 'Unprotect rex' }).click()
    const dialog = screen.getByRole('dialog', { name: 'Delete backups?' })
    await expect
      .element(dialog)
      .toMatchTextContent(
        'rex is missing, and its 3 backups may be the only copy.',
      )
    expect(protection.deleteBackups).not.toHaveBeenCalled()

    // Act
    await dialog.getByRole('button', { name: 'Delete backups' }).click()

    // Assert
    expect(protection.deleteBackups).toHaveBeenCalledExactlyOnceWith({
      id: 'rex-1f2e3d4c',
    })
    await expect.poll(() => store.getState().protection.dialogTarget).toBeNull()
    expect(toastSuccess).toHaveBeenCalledWith('Deleted the backups of rex')
  })

  test('says before the backups go that files in no backup go too', async () => {
    // Arrange
    const { screen } = await renderProtect({
      skills: [],
      records: [
        {
          ...missing,
          rescuedPath: toAbsolutePath('/home/me/userData/rex/rescued'),
        },
      ],
    })

    // Act
    await screen.getByRole('button', { name: 'Unprotect rex' }).click()

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: 'Delete backups?' }))
      .toMatchTextContent(
        'Files that a cut-off restore kept, and that are in no backup, are deleted too.',
      )
  })

  test('asks the same question when Unprotect is pressed inside the dialog, and Cancel keeps the backups', async () => {
    // Arrange
    const { screen, store } = await renderProtect({
      skills: [],
      records: [missing],
    })
    await screen.getByRole('button', { name: 'Restore rex…' }).click()

    // Act
    await screen
      .getByRole('dialog', { name: 'rex is missing' })
      .getByRole('button', { name: 'Unprotect' })
      .click()
    await screen.getByRole('button', { name: 'Cancel' }).click()

    // Assert
    expect(store.getState().protection.dialogTarget).toBeNull()
    expect(protection.unprotect).not.toHaveBeenCalled()
    expect(protection.deleteBackups).not.toHaveBeenCalled()
  })

  test('gives the focus back to the notice after Cancel', async () => {
    // Arrange
    const { screen } = await renderProtect({ skills: [], records: [missing] })
    const unprotect = screen.getByRole('button', { name: 'Unprotect rex' })
    await unprotect.click()

    // Act
    await screen.getByRole('button', { name: 'Cancel' }).click()

    // Assert
    await expect.element(unprotect).toHaveFocus()
  })

  test('keeps the notice to one button in a narrow pane, with Unprotect in the dialog behind it', async () => {
    // Arrange
    await page.viewport(264, 600)
    const { screen } = await renderProtect({ skills: [], records: [missing] })

    // Act
    const restore = screen.getByRole('button', { name: 'Restore rex…' })

    // Assert
    await expect.element(restore).toBeVisible()
    await expect
      .element(screen.getByText('Unprotect', { exact: true }))
      .not.toBeVisible()
    const strip = restore.element().closest('.border-b')
    expect(strip?.getBoundingClientRect().height).toBeLessThanOrEqual(58)
    await restore.click()
    await expect
      .element(
        screen.getByRole('dialog').getByRole('button', { name: 'Unprotect' }),
      )
      .toBeVisible()
  })

  test('reports why the backups could not be deleted', async () => {
    // Arrange
    const { screen } = await renderProtect({ skills: [], records: [missing] })
    protection.deleteBackups.mockResolvedValue({
      ok: false,
      message: 'The folder is there again. Unprotect it instead.',
    })
    await screen.getByRole('button', { name: 'Unprotect rex' }).click()

    // Act
    await screen
      .getByRole('dialog')
      .getByRole('button', { name: 'Delete backups' })
      .click()

    // Assert
    await expect
      .poll(() => toastError.mock.calls)
      .toEqual([
        [
          'Could not delete the backups',
          { description: 'The folder is there again. Unprotect it instead.' },
        ],
      ])
  })

  test('closes the dialog by itself when the record is gone', async () => {
    // Arrange
    const { screen, store } = await renderProtect({
      skills: [],
      records: [missing],
    })
    await screen.getByRole('button', { name: 'Restore rex…' }).click()

    // Act
    setProtectionRecords(store, [])

    // Assert
    await expect.poll(() => store.getState().protection.dialogTarget).toBeNull()
  })
})

describe('notices above the list', () => {
  test('reach a protected skill that lost its card, with all actions', async () => {
    // Arrange
    const { screen } = await renderProtect({
      skills: [],
      records: [createProtectionStatus(rex, { state: 'needs-repair' })],
    })
    await expect
      .element(
        screen.getByText(
          'rex has no card: its SKILL.md is gone or cannot be read, or its folder is no longer in a skills folder.',
        ),
      )
      .toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Restore rex…' }).click()

    // Assert
    const dialog = screen.getByRole('dialog', { name: 'rex needs repair' })
    await expect
      .element(dialog.getByRole('button', { name: 'Repair' }))
      .toBeVisible()
    await expect
      .element(dialog.getByRole('button', { name: 'Unprotect' }))
      .toBeVisible()
  })

  test('show a damaged record in Finder and delete it only after a question', async () => {
    // Arrange
    const { screen, store } = await renderProtect({})
    const path = toAbsolutePath('/Users/me/userData/protected-skills/old')
    revealInFinder.mockResolvedValue({ ok: true })
    store.dispatch(
      checkProtection.fulfilled(
        {
          records: [],
          unreadableRecords: [{ id: toProtectionRecordId('old'), path }],
        },
        'request',
      ),
    )

    // Act
    await screen.getByRole('button', { name: 'Reveal old in Finder' }).click()
    await screen.getByRole('button', { name: 'Delete backups of old' }).click()

    // Assert
    expect(revealInFinder).toHaveBeenCalledExactlyOnceWith(path)
    await expect
      .element(screen.getByRole('dialog', { name: 'Delete backups?' }))
      .toMatchTextContent('The record of old is damaged')
    expect(protection.deleteBackups).not.toHaveBeenCalled()
  })

  test('tell once what the upgrade did with every saved name', async () => {
    // Arrange
    const { screen, store } = await renderProtect({})

    // Act
    store.dispatch(
      adoptSavedProtection.fulfilled(
        [
          { name: toSkillName('rex'), outcome: 'protected' },
          {
            name: toSkillName('zod'),
            currentName: toSkillName('zod-two'),
            outcome: 'protected',
          },
          { name: toSkillName('yomiyasu'), outcome: 'downloaded' },
          {
            name: toSkillName('with-git'),
            outcome: 'not-protectable',
            reason: 'This folder holds a .git folder.',
          },
          { name: toSkillName('docs'), outcome: 'not-found' },
        ],
        'request',
      ),
    )

    // Assert
    const notices = screen.getByRole('region', { name: 'Protect notices' })
    await expect
      .element(notices.getByText('rex, zod-two (was zod)'))
      .toBeVisible()
    await expect
      .element(notices)
      .toMatchTextContent(
        'No longer protected, because they can be downloaded again: yomiyasu',
      )
    await expect
      .element(notices)
      .toMatchTextContent('with-git (This folder holds a .git folder.)')
    await expect
      .element(notices)
      .toMatchTextContent('No longer installed: docs')
    await screen
      .getByRole('button', { name: 'Close the notice about Protect' })
      .click()
    expect(notices.query()).toBeNull()
  })

  test('are absent when there is nothing to say', async () => {
    // Act
    const { screen } = await renderProtect({
      records: [createProtectionStatus(rex)],
    })

    // Assert
    expect(
      screen.getByRole('region', { name: 'Protect notices' }).query(),
    ).toBeNull()
  })
})

test.each(['dark', 'light'] as const)(
  'the reason of a refusal stays readable in the %s theme (AA 4.5:1)',
  async (mode) => {
    // Arrange
    onTestFinished(paintPage(mode))
    const { screen, openSkill } = await renderProtect({})
    protection.protect.mockResolvedValue({
      items: [{ path: SHARED_REX, error: 'This folder holds a .git folder.' }],
    })
    openSkill()

    // Act
    await screen.getByRole('button', { name: 'Protect', exact: true }).click()

    // Assert
    const alert = screen.getByRole('alert')
    await expect.element(alert).toBeVisible()
    expect(await readContrast(alert.element())).toBeGreaterThanOrEqual(4.5)
  },
)
