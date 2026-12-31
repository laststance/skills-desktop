import * as fs from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

import { filesystemIdentityFromStats } from '@/main/services/filesystemIdentity'
import {
  createProtectionTestHome,
  deleteByForce,
  isRoot,
  readMode,
  readSkill,
  removeTestHome,
  resetTestHome,
  writeSkill,
} from '@/main/services/protection/protectionTestHome'
import { IPC_CHANNELS } from '@/shared/ipc-channels'
import type { Skill } from '@/shared/types'
import { toAbsolutePath, toSkillName } from '@/shared/types'

const testHome = createProtectionTestHome('skills-guard-')
const handlers = vi.hoisted(
  () => new Map<string, (...args: unknown[]) => Promise<unknown>>(),
)
const trashItem = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  ipcMain: {
    handle: (
      channel: string,
      handler: (...args: unknown[]) => Promise<unknown>,
    ) => handlers.set(channel, handler),
  },
  shell: { trashItem },
}))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => testHome.home,
}))
vi.mock('os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => testHome.home,
}))

const { registerSkillsHandlers } = await import('./skills')
const { registerSkillLockHandlers } = await import('./skillLock')
const { openRecordStore } =
  await import('@/main/services/protection/protectionRecords')
const protection = await import('@/main/services/protection/protectionService')
const { flushPruneQueue, pruneLockEntries, queuePrune, scanStaleLockEntries } =
  await import('@/main/services/skillLockService')

/** Protected skill in the shared folder, with a link in the Cursor folder. */
const rexPath = toAbsolutePath(join(testHome.sourceDir, 'rex'))
const rexLink = join(testHome.cursorDir, 'rex')
/** Protected skill that lives only in the Claude Code folder. */
const locoPath = toAbsolutePath(join(testHome.claudeDir, 'loco'))
const lockFile = join(testHome.home, '.agents', '.skill-lock.json')

/** Call a registered handler the way the renderer does. */
async function invoke(channel: string, options: unknown): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`No handler registered for ${channel}`)
  return handler(
    { sender: { send: vi.fn() } },
    ...(options === undefined ? [] : [options]),
  )
}

/** Identity the window reviewed. */
async function review(path: string) {
  return filesystemIdentityFromStats(await fs.lstat(path))
}

/**
 * Every channel that can delete something, with a call that aims at a protected
 * skill, and one that aims at its links while it is missing.
 */
const DESTRUCTIVE_CALLS: Array<{
  channel: string
  whileThere: () => Promise<unknown>
  whileMissing: () => Promise<unknown>
}> = [
  {
    channel: 'skills:deleteSkills',
    whileThere: async () => ({
      items: [
        {
          skillName: 'rex',
          skillPath: rexPath,
          filesystemIdentity: await review(rexPath),
        },
        {
          skillName: 'loco',
          skillPath: locoPath,
          filesystemIdentity: await review(locoPath),
        },
      ],
    }),
    whileMissing: async () => ({
      items: [
        {
          skillName: 'rex',
          skillPath: rexPath,
          filesystemIdentity: await review(rexLink),
        },
      ],
    }),
  },
  {
    channel: 'skills:unlinkFromAgent',
    whileThere: async () => ({
      skillName: 'loco',
      agentId: 'claude-code',
      linkPath: locoPath,
      confirmedLocalDirectoryDelete: true,
      reviewedDirectoryIdentity: await review(locoPath),
    }),
    whileMissing: async () => ({
      skillName: 'rex',
      agentId: 'cursor',
      linkPath: rexLink,
      targetPath: rexPath,
    }),
  },
  {
    channel: 'skills:unlinkManyFromAgent',
    whileThere: async () => ({
      agentId: 'cursor',
      items: [{ skillName: 'rex', linkPath: rexLink, targetPath: rexPath }],
    }),
    whileMissing: async () => ({
      agentId: 'cursor',
      items: [{ skillName: 'rex', linkPath: rexLink, targetPath: rexPath }],
    }),
  },
  {
    channel: 'skills:removeAllFromAgent',
    whileThere: async () => ({
      agentId: 'claude-code',
      agentPath: testHome.claudeDir,
      filesystemIdentity: await review(testHome.claudeDir),
    }),
    whileMissing: async () => ({
      agentId: 'cursor',
      agentPath: testHome.cursorDir,
      filesystemIdentity: await review(testHome.cursorDir),
    }),
  },
  {
    channel: 'skills:clearOrphanSymlinks',
    whileThere: async () => ({
      items: [
        {
          skillName: 'rex',
          links: [
            { agentId: 'cursor', linkPath: rexLink, targetPath: rexPath },
          ],
        },
      ],
    }),
    whileMissing: async () => ({
      items: [
        {
          skillName: 'rex',
          links: [
            { agentId: 'cursor', linkPath: rexLink, targetPath: rexPath },
          ],
        },
      ],
    }),
  },
  {
    channel: 'skills:clearBrokenSymlinkSlots',
    whileThere: async () => ({
      items: [
        {
          agentId: 'cursor',
          linkName: 'rex',
          linkPath: rexLink,
          targetPath: rexPath,
        },
      ],
    }),
    whileMissing: async () => ({
      items: [
        {
          agentId: 'cursor',
          linkName: 'rex',
          linkPath: rexLink,
          targetPath: rexPath,
        },
      ],
    }),
  },
  {
    channel: 'skills:lock:prune',
    whileThere: async () => ({ names: ['rex'] }),
    whileMissing: async () => ({ names: ['rex'] }),
  },
]

/** Channels under `skills:` that never remove anything the user can miss. */
const HARMLESS_CHANNELS = [
  'skills:copyToAgents',
  'skills:createSymlinks',
  'skills:deleteProgress',
  'skills:getAll',
  'skills:lock:read',
  'skills:lock:scanStale',
  'skills:restoreDeletedSkills',
]

describe.skipIf(isRoot)('Protect in every channel that deletes', () => {
  beforeAll(() => {
    registerSkillsHandlers()
    registerSkillLockHandlers()
  })

  beforeEach(async () => {
    await resetTestHome(testHome)
    openRecordStore(testHome.userData)
    trashItem.mockReset()
    trashItem.mockImplementation(async (path: string) =>
      fs.rm(path, { recursive: true }),
    )
    await writeSkill(rexPath, { 'SKILL.md': '# Rex', 'docs/a.md': 'a' })
    await writeSkill(locoPath, { 'SKILL.md': '# Loco' })
    await fs.symlink(rexPath, rexLink)
    // A recorded repository makes the lock prune possible for `rex`.
    await fs.writeFile(
      lockFile,
      JSON.stringify({ version: 3, skills: { rex: { source: 'me/rex' } } }),
    )
    for (const [path, name] of [
      [rexPath, 'rex'],
      [locoPath, 'loco'],
    ] as const) {
      await protection.protectFolder({ path, skillName: toSkillName(name) })
    }
  })

  afterAll(async () => {
    openRecordStore(null)
    await removeTestHome(testHome)
  })

  test('covers every channel under skills:, so a new one must be placed in a list', () => {
    // Arrange
    const channels = Object.values(IPC_CHANNELS).filter((channel) =>
      channel.startsWith('skills:'),
    )

    // Act
    const covered = [
      ...DESTRUCTIVE_CALLS.map(({ channel }) => channel),
      ...HARMLESS_CHANNELS,
    ]

    // Assert
    expect(covered.sort()).toEqual([...channels].sort())
  })

  test.each(DESTRUCTIVE_CALLS)(
    '$channel keeps protected skills, their files and their links',
    async ({ channel, whileThere }) => {
      // Arrange
      const options = await whileThere()

      // Act
      await invoke(channel, options)

      // Assert
      expect(await readSkill(rexPath)).toEqual({
        'SKILL.md': '# Rex',
        'docs/': 'folder',
        'docs/a.md': 'a',
      })
      expect(await readSkill(locoPath)).toEqual({ 'SKILL.md': '# Loco' })
      expect(await fs.readlink(rexLink)).toBe(rexPath)
      const { records } = await protection.checkProtection()
      expect(records.map(({ state }) => state)).toEqual([
        'protected',
        'protected',
      ])
    },
  )

  test.each(DESTRUCTIVE_CALLS)(
    '$channel keeps the links of a missing protected skill, so Restore can use them',
    async ({ channel, whileMissing }) => {
      // Arrange
      await deleteByForce(rexPath)
      const options = await whileMissing()

      // Act
      await invoke(channel, options)

      // Assert
      expect(await fs.readlink(rexLink)).toBe(rexPath)
    },
  )

  test('answers a refused delete with the reason and a code', async () => {
    // Act
    const result = await invoke('skills:deleteSkills', {
      items: [
        {
          skillName: 'loco',
          skillPath: locoPath,
          filesystemIdentity: await review(locoPath),
        },
      ],
    })

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName: 'loco',
          outcome: 'error',
          error: {
            message: 'loco is protected. Unprotect it first.',
            code: 'EPROTECTED',
          },
        },
      ],
    })
  })

  test('deletes a skill at once after Unprotect and a new scan', async () => {
    // Arrange
    const { records } = await protection.checkProtection()
    const rex = records.find(({ skillName }) => skillName === 'rex')
    if (!rex) throw new Error('rex is not protected')
    await protection.unprotectFolder(rex.id)

    // Act
    const result = await invoke('skills:deleteSkills', {
      items: [
        {
          skillName: 'rex',
          skillPath: rexPath,
          filesystemIdentity: await review(rexPath),
        },
      ],
    })

    // Assert
    expect(result).toMatchObject({
      items: [
        {
          outcome: 'deleted',
          removed: [
            { path: rexPath, kind: 'folder' },
            { path: rexLink, kind: 'symlink' },
          ],
        },
      ],
    })
    await expect(fs.lstat(rexPath)).rejects.toThrow('ENOENT')
  })

  test('does not offer or prune the lock record of a missing protected skill, also not by itself after a delete', async () => {
    // Arrange
    await deleteByForce(rexPath)

    // Act
    const scan = await scanStaleLockEntries()
    queuePrune(toSkillName('rex'))
    await flushPruneQueue()

    // Assert
    expect(scan).toEqual({ status: 'ok', names: [], unprunable: [] })
    expect(await fs.readlink(rexLink)).toBe(rexPath)
    expect(JSON.parse(await fs.readFile(lockFile, 'utf8')).skills).toEqual({
      rex: { source: 'me/rex' },
    })
  })

  test('answers the lock scan and the prune also while a skills folder cannot be read', async () => {
    // Arrange: `docs` is gone, and nobody can tell what is in the agent folder.
    await fs.writeFile(
      lockFile,
      JSON.stringify({ version: 3, skills: { docs: { source: 'me/docs' } } }),
    )
    await fs.chmod(testHome.cursorDir, 0o000)

    // Act
    const scan = await scanStaleLockEntries()
    const prune = await pruneLockEntries([toSkillName('docs')])

    // Assert
    expect(scan).toEqual({ status: 'ok', names: [], unprunable: [] })
    expect(prune).toMatchObject({ pruned: [], skipped: ['docs'] })
  })

  test('copies a protected skill to an agent as a normal folder', async () => {
    // Act
    await invoke('skills:copyToAgents', {
      skillName: 'rex',
      sourcePath: rexPath,
      targetAgentIds: ['claude-code'],
    })

    // Assert
    const copy = join(testHome.claudeDir, 'rex')
    expect(readMode(copy)).toBe('755')
    expect(readMode(join(copy, 'docs'))).toBe('755')
    await expect(fs.rm(copy, { recursive: true })).resolves.toBeUndefined()
  })

  test('copies a skill as a normal folder also when its backup record is damaged', async () => {
    // Arrange
    const [record] = await fs.readdir(testHome.storeDir)
    await fs.writeFile(join(testHome.storeDir, record, 'record.json'), '{')
    const name = record.startsWith('rex') ? 'rex' : 'loco'
    const agentId = name === 'rex' ? 'claude-code' : 'cursor'

    // Act
    await invoke('skills:copyToAgents', {
      skillName: `${name}-copy`,
      sourcePath: name === 'rex' ? rexPath : locoPath,
      targetAgentIds: [agentId],
    })

    // Assert
    const folder =
      agentId === 'cursor' ? testHome.cursorDir : testHome.claudeDir
    expect(readMode(join(folder, `${name}-copy`))).toBe('755')
  })

  test('copies a skill also while the backup record of another one cannot be read', async () => {
    // Arrange
    const records = await fs.readdir(testHome.storeDir)
    const locoRecord = records.find((name) => name.startsWith('loco')) ?? ''
    await fs.chmod(join(testHome.storeDir, locoRecord, 'record.json'), 0o000)

    // Act
    const result = await invoke('skills:copyToAgents', {
      skillName: 'rex',
      sourcePath: rexPath,
      targetAgentIds: ['claude-code'],
    })

    // Assert
    expect(result).toMatchObject({ copied: 1, failures: [] })
    const copy = join(testHome.claudeDir, 'rex')
    expect(readMode(join(copy, 'docs'))).toBe('755')
  })

  test('copies a skill only after a Protect that is running, so it never opens a folder that was just protected', async () => {
    // Arrange
    const finished: string[] = []
    const protect = protection.runInProtectionQueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      finished.push('Protect')
    })

    // Act
    const copy = invoke('skills:copyToAgents', {
      skillName: 'rex',
      sourcePath: rexPath,
      targetAgentIds: ['claude-code'],
    }).then(() => finished.push('copy'))
    await Promise.all([protect, copy])

    // Assert
    expect(finished).toEqual(['Protect', 'copy'])
  })

  test('hides the orphan row of a missing protected skill, but keeps one with another broken link', async () => {
    // Arrange
    await deleteByForce(rexPath)
    const strangerLink = join(testHome.cursorDir, 'gone')
    await fs.symlink(join(testHome.sourceDir, 'gone'), strangerLink)

    // Act
    const onlyWaiting = await invoke('skills:getAll', undefined)
    await fs.symlink('/nowhere', join(testHome.claudeDir, 'rex'))
    const withAnother = await invoke('skills:getAll', undefined)

    // Assert
    expect(onlyWaiting).toMatchObject([{ name: 'gone' }, { name: 'loco' }])
    expect(onlyWaiting).toHaveLength(2)
    expect(withAnother).toMatchObject([
      { name: 'gone' },
      { name: 'loco' },
      { name: 'rex', isOrphan: true },
    ])
  })

  // protects=Restore still finds the source link of a missing protected skill; fails_when=the link gets an orphan row or a cleanup removes it; no_claim=links that go through more than one other link
  test('hides and keeps a source link that waits for a missing protected skill', async () => {
    // Arrange
    const sourceLink = join(testHome.sourceDir, 'loco')
    await fs.symlink(locoPath, sourceLink)
    await deleteByForce(locoPath)
    const link = { agentId: null, linkPath: sourceLink, targetPath: locoPath }

    // Act
    const skills = await invoke('skills:getAll', undefined)
    const orphanResult = await invoke('skills:clearOrphanSymlinks', {
      items: [{ skillName: 'loco', links: [link] }],
    })
    const slotResult = await invoke('skills:clearBrokenSymlinkSlots', {
      items: [{ linkName: 'loco', ...link }],
    })

    // Assert
    expect(skills).toMatchObject([{ name: 'rex' }])
    expect(skills).toHaveLength(1)
    expect(orphanResult).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'EPROTECTED' } }],
    })
    expect(slotResult).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'EPROTECTED' } }],
    })
    expect(await fs.readlink(sourceLink)).toBe(locoPath)
  })

  // protects=a dead link that blocks Restore can be removed in the app, and that counts as success; fails_when=the row offers a link Restore needs, the cleanup reports an error, or Restore still finds something in the way; no_claim=what the window says, its own tests cover that
  test('offers only the dead link in the place of a missing protected skill, so Restore works after the cleanup', async () => {
    // Arrange
    await deleteByForce(rexPath)
    await fs.symlink('/nowhere', rexPath)

    // Act
    const skills = await invoke('skills:getAll', undefined)
    const result = await invoke('skills:clearOrphanSymlinks', {
      items: [
        {
          skillName: 'rex',
          links: [{ agentId: null, linkPath: rexPath, targetPath: '/nowhere' }],
        },
      ],
    })
    const { records } = await protection.checkProtection()
    const rex = records.find(({ skillName }) => skillName === 'rex')
    if (!rex) throw new Error('rex has no record')
    await protection.restoreVersion(rex.id, rex.versions[0].id)

    // Assert
    expect(skills).toMatchObject([
      { name: 'loco' },
      {
        name: 'rex',
        isOrphan: true,
        path: rexPath,
        brokenSourceLink: { linkPath: rexPath, targetPath: '/nowhere' },
        symlinks: expect.arrayContaining([
          expect.objectContaining({ agentId: 'cursor', status: 'missing' }),
        ]),
      },
    ])
    expect(result).toEqual({
      items: [
        {
          skillName: 'rex',
          outcome: 'orphan-cleared',
          removed: [{ path: rexPath, kind: 'symlink' }],
        },
      ],
    })
    expect(await readSkill(rexPath)).toMatchObject({ 'SKILL.md': '# Rex' })
    expect(await fs.readlink(rexLink)).toBe(rexPath)
  })

  // protects=Restore can be unblocked also when an agent folder is the source folder itself; fails_when=the refused link of another agent, listed before it, ends the cleanup; no_claim=other ways to share a folder
  test('frees the place of a missing protected skill through an agent folder that is a link to the source folder', async () => {
    // Arrange
    const codexDir = join(testHome.home, '.codex', 'skills')
    await fs.mkdir(join(testHome.home, '.codex'))
    await fs.symlink(testHome.sourceDir, codexDir)
    await deleteByForce(rexPath)
    await fs.symlink('/nowhere', rexPath)

    // Act
    const skills = (await invoke('skills:getAll', undefined)) as Skill[]
    const links = (skills.find(({ name }) => name === 'rex')?.symlinks ?? [])
      .filter(({ status }) => status === 'broken')
      .map(({ agentId, linkPath, targetPath }) => ({
        agentId,
        linkPath,
        targetPath,
      }))
    const result = await invoke('skills:clearOrphanSymlinks', {
      items: [{ skillName: 'rex', links }],
    })

    // Assert
    expect(links).toEqual([
      {
        agentId: 'codex',
        linkPath: join(codexDir, 'rex'),
        targetPath: '/nowhere',
      },
    ])
    expect(result).toMatchObject({ items: [{ outcome: 'orphan-cleared' }] })
    await expect(fs.lstat(rexPath)).rejects.toThrow(/ENOENT/)
    expect(await fs.readlink(rexLink)).toBe(rexPath)
  })

  // protects=a link that has to stay does not keep the other dead links of its row; fails_when=the first refusal ends the cleanup, so the same row fails on every try; no_claim=refusals for other reasons, they take the same way
  test('removes the other dead links of an orphan when Protect keeps one', async () => {
    // Arrange
    const sourceLink = join(testHome.sourceDir, 'loco')
    const strangerLink = join(testHome.cursorDir, 'loco')
    await fs.symlink(locoPath, sourceLink)
    await deleteByForce(locoPath)
    await fs.symlink('/nowhere', strangerLink)

    // Act
    const skills = await invoke('skills:getAll', undefined)
    const result = await invoke('skills:clearOrphanSymlinks', {
      items: [
        {
          skillName: 'loco',
          links: [
            { agentId: null, linkPath: sourceLink, targetPath: locoPath },
            {
              agentId: 'cursor',
              linkPath: strangerLink,
              targetPath: '/nowhere',
            },
          ],
        },
      ],
    })

    // Assert
    const [loco] = skills as Skill[]
    expect(loco).toMatchObject({ name: 'loco', path: strangerLink })
    expect(loco.brokenSourceLink).toBeUndefined()
    expect(result).toMatchObject({
      items: [
        {
          outcome: 'error',
          error: { code: 'EPROTECTED' },
          removed: [{ path: strangerLink, kind: 'symlink' }],
        },
      ],
    })
    expect(await fs.readlink(sourceLink)).toBe(locoPath)
    await expect(fs.lstat(strangerLink)).rejects.toThrow(/ENOENT/)
  })

  // protects=Symlink Health does not offer an agent link that Protect always refuses, while Add still sees that its place is taken; fails_when=the slot looks like any other broken link, or like a free one; no_claim=what the window shows, its own tests cover that
  test('marks an agent link that waits for a missing protected skill on a usable skill of the same name, until Restore', async () => {
    // Arrange
    await deleteByForce(rexPath)
    await writeSkill(join(testHome.claudeDir, 'rex'), { 'SKILL.md': '# Rex' })
    const readCursorSlot = async () => {
      const skills = (await invoke('skills:getAll', undefined)) as Skill[]
      const rex = skills.find(({ name }) => name === 'rex')
      return rex?.symlinks.find(({ agentId }) => agentId === 'cursor')
    }

    // Act
    const whileMissing = await readCursorSlot()
    const { records } = await protection.checkProtection()
    const record = records.find(({ skillName }) => skillName === 'rex')
    if (!record) throw new Error('rex has no record')
    await protection.restoreVersion(record.id, record.versions[0].id)
    const afterRestore = await readCursorSlot()

    // Assert
    expect(whileMissing).toMatchObject({
      status: 'broken',
      linkPath: rexLink,
      waitsForRestore: true,
    })
    expect(afterRestore).toMatchObject({ status: 'valid', linkPath: rexLink })
    expect(afterRestore?.waitsForRestore).toBeUndefined()
  })

  // protects=Symlink Health does not offer a link that Protect always refuses; fails_when=the link is reported on the usable skill and every cleanup fails; no_claim=agent links, the test above covers them
  test('does not report a source link that waits for a missing protected skill on a usable skill of the same name', async () => {
    // Arrange
    await fs.symlink(locoPath, join(testHome.sourceDir, 'loco'))
    await deleteByForce(locoPath)
    await writeSkill(join(testHome.cursorDir, 'loco'), { 'SKILL.md': '# Loco' })

    // Act
    const skills = (await invoke('skills:getAll', undefined)) as Skill[]

    // Assert
    const loco = skills.find(({ name }) => name === 'loco')
    expect(loco).toMatchObject({ isOrphan: false })
    expect(loco?.brokenSourceLink).toBeUndefined()
  })
})
