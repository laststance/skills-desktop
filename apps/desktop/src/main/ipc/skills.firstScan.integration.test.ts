import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeEach, expect, test, vi } from 'vitest'

import type { Skill } from '@/shared/types'

const home = mkdtempSync(join(tmpdir(), 'skills-first-scan-'))
const source = join(home, '.agents', 'skills')
const handlers = new Map<string, (event: unknown) => Promise<unknown>>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, run: (event: unknown) => Promise<unknown>) =>
      handlers.set(channel, run),
  },
  shell: {},
}))
vi.mock('@/main/constants', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  SOURCE_DIR: source,
  TRASH_DIR: join(home, '.agents', '.trash'),
  AGENTS: [],
}))

const { registerSkillsHandlers, startFirstSkillScan } = await import('./skills')
registerSkillsHandlers()

beforeEach(() => {
  rmSync(source, { recursive: true, force: true })
  mkdirSync(source, { recursive: true })
  vi.stubEnv('XDG_STATE_HOME', join(home, 'state'))
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

/** Put a skill on the disk.
 * @example installSkill('review')
 */
function installSkill(name: string): void {
  mkdirSync(join(source, name), { recursive: true })
  writeFileSync(join(source, name, 'SKILL.md'), `---\nname: ${name}\n---\n`)
}

/** Ask for the list as a window does.
 * @returns The names in the list.
 * @example await listSkillNames() // => ['review']
 */
async function listSkillNames(): Promise<string[]> {
  const skills = (await handlers.get('skills:getAll')?.({})) as Skill[]
  return skills.map(({ name }) => name)
}

// protects=the first list shows a folder that the clean-up of an interrupted Protect moved back; fails_when=the scan reads the folders before the clean-up ends; no_claim=the clean-up itself
test('the first list after launch waits until an interrupted Protect is cleaned up', async () => {
  // Arrange
  let finishCleanUp = (): void => undefined
  startFirstSkillScan(
    new Promise((resolve) => {
      finishCleanUp = resolve
    }),
  )

  // Act
  const names = listSkillNames()
  installSkill('moved-back')
  finishCleanUp()

  // Assert
  expect(await names).toEqual(['moved-back'])
})

// protects=Refresh shows what changed since launch; fails_when=the scan from launch is handed out more than once; no_claim=nothing about the first list
test('every list after the first one reads the folders again', async () => {
  // Arrange
  installSkill('at-launch')
  startFirstSkillScan(Promise.resolve())
  const first = await listSkillNames()
  installSkill('added-later')

  // Act
  const second = await listSkillNames()

  // Assert
  expect(first).toEqual(['at-launch'])
  expect(second).toEqual(['added-later', 'at-launch'])
})
