import {
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeEach, expect, test, vi } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'skills-inventory-'))
const source = join(home, '.agents', 'skills')
const agent = join(home, '.config', 'goose', 'skills')
const lockDir = join(home, 'state', 'skills')

vi.mock('../constants', () => ({
  SOURCE_DIR: source,
  TRASH_DIR: join(home, '.agents', '.trash'),
  AGENTS: [{ id: 'goose', name: 'Goose', path: agent }],
}))

const { scanSkills, getSourceStats } = await import('./skillScanner')
const { syncPreview } = await import('./syncService')
const { scanAgents } = await import('./agentScanner')

beforeEach(() => {
  rmSync(home, { recursive: true, force: true })
  for (const path of [source, agent, lockDir])
    mkdirSync(path, { recursive: true })
  vi.stubEnv('XDG_STATE_HOME', join(home, 'state'))
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

/** Write a real manifest so the scanner can distinguish the directory from its display name.
 * @example installFixture(source, 'blue', 'Review')
 */
function installFixture(parent: string, dir: string, title: string): void {
  mkdirSync(join(parent, dir), { recursive: true })
  writeFileSync(
    join(parent, dir, 'SKILL.md'),
    `---\nname: ${title}\ndescription: A QA fixture\n---\n`,
  )
}

/** Write the CLI's lock envelope, including malformed entries for recovery tests.
 * @example writeLock({ review: { source: 'demo/review' } })
 */
function writeLock(skills: Record<string, unknown>): void {
  writeFileSync(
    join(lockDir, '.skill-lock.json'),
    JSON.stringify({ version: 3, skills }),
  )
}

test('a linked source with a manifest appears in Installed and the sidebar without becoming a cleanup target', async () => {
  // Arrange
  installFixture(home, 'checkout', 'Linked skill')
  symlinkSync('../../checkout', join(source, 'linked'))
  symlinkSync('../../absent', join(source, 'broken'))

  // Act
  const [skills, stats, cleanup] = await Promise.all([
    scanSkills(),
    getSourceStats(),
    syncPreview({ agentId: 'goose' }),
  ])

  // Assert
  expect(
    skills.map((skill) => [
      skill.name,
      skill.path,
      skill.filesystemIdentity?.kind,
    ]),
  ).toEqual([['Linked skill', join(source, 'linked'), 'symlink']])
  expect(stats.skillCount).toBe(1)
  expect(cleanup.toCreate).toBe(0)
  expect(readlinkSync(join(source, 'linked'))).toBe('../../checkout')
})

test('two source folders with the same title keep separate rows and their own repository links', async () => {
  // Arrange
  installFixture(source, 'blue', 'Review')
  installFixture(source, 'green', 'Review')
  writeLock({
    blue: { source: 'fixture/blue' },
    green: { source: 'fixture/green' },
  })

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills.map((skill) => [skill.name, skill.source])).toEqual([
    ['blue', 'fixture/blue'],
    ['green', 'fixture/green'],
  ])
})

test('a renamed source linked into an agent occupies one agent slot and one Installed row', async () => {
  // Arrange
  installFixture(source, 'renamed-dir', 'Readable title')
  symlinkSync(join(source, 'renamed-dir'), join(agent, 'renamed-dir'))

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills.map((skill) => [skill.name, skill.symlinkCount])).toEqual([
    ['Readable title', 1],
  ])
  expect(skills[0].symlinks[0].linkPath).toBe(join(agent, 'renamed-dir'))
})

test('an invalid repository field leaves only that skill local while a separately keyed CLI source remains actionable', async () => {
  // Arrange
  installFixture(source, 'bad', 'bad')
  installFixture(source, 'fancy-skill', 'Readable title')
  writeLock({
    bad: {
      source: { label: 'wrong type' },
      sourceUrl: 'https://example.org/bad',
    },
    'Fancy Skill': {
      source: 'fixture/fancy',
      sourceUrl: 'https://example.org/fancy.git',
    },
  })

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills.find((skill) => skill.name === 'bad')).toMatchObject({
    name: 'bad',
  })
  expect(skills.find((skill) => skill.name === 'bad')?.source).toBeUndefined()
  expect(skills.find((skill) => skill.name === 'Readable title')).toMatchObject(
    {
      source: 'fixture/fancy',
      sourceUrl: 'https://example.org/fancy.git',
    },
  )
})

test('a recorded source named Local cannot pose as the filter row for skills without a repository', async () => {
  // Arrange
  installFixture(source, 'posing', 'posing')
  writeLock({ posing: { source: 'Local', sourceType: 'git' } })

  // Act
  const [skill] = await scanSkills()

  // Assert
  expect(skill.name).toBe('posing')
  expect(skill.source).toBeUndefined()
})

test('a directory shared by two normalized lock keys never inherits a guessed repository', async () => {
  // Arrange
  installFixture(source, 'code-review', 'code-review')
  writeLock({
    'Code Review': { source: 'fixture/first' },
    'code-review': { source: 'fixture/second' },
  })

  // Act
  const [skill] = await scanSkills()

  // Assert
  expect(skill.name).toBe('code-review')
  expect(skill.source).toBeUndefined()
  expect(skill.isSourceUnreadable).toBe(true)
})

test('one GitHub repository recorded in two spellings is one repository in Installed', async () => {
  // Arrange — GitHub names ignore upper and lower case
  installFixture(source, 'first', 'first')
  installFixture(source, 'second', 'second')
  writeLock({
    first: { source: 'Vercel-Labs/skills', sourceType: 'github' },
    second: { source: 'vercel-labs/skills', sourceType: 'github' },
  })

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills.map((skill) => skill.source)).toEqual([
    'Vercel-Labs/skills',
    'Vercel-Labs/skills',
  ])
})

test('a lock file that cannot be read marks every skill, so Local is not taken as proof', async () => {
  // Arrange — the shape a killed `npx skills` leaves behind
  installFixture(source, 'recorded', 'recorded')
  writeFileSync(join(lockDir, '.skill-lock.json'), '{ "version": 3, "skil')

  // Act
  const [skill] = await scanSkills()

  // Assert
  expect(skill.source).toBeUndefined()
  expect(skill.isSourceUnreadable).toBe(true)
})

test('a machine without a lock file has local skills, not unreadable ones', async () => {
  // Arrange
  installFixture(source, 'handmade', 'handmade')

  // Act
  const [skill] = await scanSkills()

  // Assert
  expect(skill.source).toBeUndefined()
  expect(skill.isSourceUnreadable).toBeUndefined()
})

test.each([
  'git@github.com:vercel-labs/skills.git',
  'ssh://git@github.com/vercel-labs/skills.git',
  'ssh://git@ssh.github.com:443/vercel-labs/skills',
])(
  'a skill installed from %s belongs to the same repository as one installed over HTTPS',
  async (address) => {
    // Arrange — the skills CLI keeps an SSH address as it is
    installFixture(source, 'over-https', 'over-https')
    installFixture(source, 'over-ssh', 'over-ssh')
    writeLock({
      'over-https': { source: 'Vercel-Labs/skills', sourceType: 'github' },
      'over-ssh': { source: address, sourceType: 'git', sourceUrl: address },
    })

    // Act
    const skills = await scanSkills()

    // Assert
    expect(skills.map((skill) => skill.source)).toEqual([
      'Vercel-Labs/skills',
      'Vercel-Labs/skills',
    ])
  },
)

test.each([
  'https://git.example.org/Team/Skills.git',
  'https://github.com:x@git.example.org/Skills',
  'git@github.com.example.org:Team/Skills.git',
])(
  'a repository on another Git host keeps its address: %s',
  async (address) => {
    // Arrange
    installFixture(source, 'elsewhere', 'elsewhere')
    writeLock({
      elsewhere: { source: address, sourceType: 'git', sourceUrl: address },
    })

    // Act
    const [skill] = await scanSkills()

    // Assert
    expect(skill.source).toBe(address)
  },
)

/** Skills CLI 1.5.10 and older recorded `owner/repo` for every HTTPS host. */
test.each([
  {
    host: 'GitHub',
    address: 'https://github.com/Team/Skills.git',
    expected: ['Team/Skills', 'Team/Skills'],
  },
  {
    host: 'another Git host',
    address: 'https://git.example.org/Team/Skills.git',
    expected: ['Team/Skills', 'team/skills'],
  },
])(
  'two spellings in old records from $host give $expected',
  async ({ address, expected }) => {
    // Arrange
    installFixture(source, 'first', 'first')
    installFixture(source, 'second', 'second')
    writeLock({
      first: { source: 'Team/Skills', sourceType: 'git', sourceUrl: address },
      second: {
        source: 'team/skills',
        sourceType: 'git',
        sourceUrl: address.toLowerCase(),
      },
    })

    // Act
    const skills = await scanSkills()

    // Assert
    expect(skills.map((skill) => skill.source)).toEqual(expected)
  },
)

test('a record with a damaged type still names its repository', async () => {
  // Arrange
  installFixture(source, 'recorded', 'recorded')
  writeLock({ recorded: { source: 'vercel-labs/skills', sourceType: null } })

  // Act
  const [skill] = await scanSkills()

  // Assert
  expect(skill.source).toBe('vercel-labs/skills')
  expect(skill.isSourceUnreadable).toBeUndefined()
})

test('two repositories on another Git host stay apart when only upper and lower case differ', async () => {
  // Arrange — only GitHub promises that both names are one repository
  installFixture(source, 'first', 'first')
  installFixture(source, 'second', 'second')
  writeLock({
    first: {
      source: 'https://git.example.org/Team/Skills.git',
      sourceType: 'git',
      sourceUrl: 'https://git.example.org/Team/Skills.git',
    },
    second: {
      source: 'https://git.example.org/team/skills.git',
      sourceType: 'git',
      sourceUrl: 'https://git.example.org/team/skills.git',
    },
  })

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills.map((skill) => skill.source)).toEqual([
    'https://git.example.org/Team/Skills.git',
    'https://git.example.org/team/skills.git',
  ])
})

test('a skill keeps its repository while an interrupted lock repair waits to finish', async () => {
  // Arrange — the lock file is moved away and only its recovery copy is left
  installFixture(source, 'recorded', 'recorded')
  writeFileSync(
    join(lockDir, '.skill-lock.json.recovering'),
    JSON.stringify({
      version: 3,
      skills: {
        recorded: { source: 'vercel-labs/skills', sourceType: 'github' },
      },
    }),
  )

  // Act
  const [skill] = await scanSkills()

  // Assert
  expect(skill.source).toBe('vercel-labs/skills')
  expect(skill.isSourceUnreadable).toBeUndefined()
})

test('a repository that only an open lock repair still knows is shown', async () => {
  // Arrange — `npx skills` was stopped, and the repair merged only on the next write
  installFixture(source, 'kept', 'kept')
  installFixture(source, 'lost', 'lost')
  writeLock({ kept: { source: 'vercel-labs/skills', sourceType: 'github' } })
  writeFileSync(
    join(lockDir, '.skill-lock.json.recovering'),
    JSON.stringify({
      version: 3,
      skills: { lost: { source: 'mattpocock/skills', sourceType: 'github' } },
    }),
  )

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills.map((skill) => skill.source)).toEqual([
    'vercel-labs/skills',
    'mattpocock/skills',
  ])
})

test('a damaged record marks only its own skill, so Local is not taken as proof', async () => {
  // Arrange
  installFixture(source, 'damaged', 'damaged')
  installFixture(source, 'handmade', 'handmade')
  writeLock({ damaged: { source: null, sourceType: 'github' } })

  // Act
  const skills = await scanSkills()

  // Assert
  expect(
    skills.map((skill) => [skill.name, skill.source, skill.isSourceUnreadable]),
  ).toEqual([
    ['damaged', undefined, true],
    ['handmade', undefined, undefined],
  ])
})

test('reports where the skill lock is, so the sidebar can offer to show it', async () => {
  // Arrange
  writeLock({})

  // Act
  const stats = await getSourceStats()

  // Assert
  expect(stats.skillLockPath).toBe(join(lockDir, '.skill-lock.json'))
})

test('reports no skill lock while there is no such file', async () => {
  // Arrange: a folder with that name is not a skill lock either.
  const withoutFile = await getSourceStats()
  mkdirSync(join(lockDir, '.skill-lock.json'))

  // Act
  const withFolder = await getSourceStats()

  // Assert
  expect(withoutFile.skillLockPath).toBeNull()
  expect(withFolder.skillLockPath).toBeNull()
})

test('an agent folder without SKILL.md counts neither in the list nor in the sidebar', async () => {
  // Arrange: three shared skills. The agent links one, has its own copy of the
  // second, and an empty folder with the name of the third.
  installFixture(source, 'linked', 'linked')
  installFixture(source, 'copied', 'copied')
  installFixture(source, 'empty', 'empty')
  symlinkSync(join(source, 'linked'), join(agent, 'linked'))
  installFixture(agent, 'copied', 'copied')
  mkdirSync(join(agent, 'empty'))

  // Act
  const [skills, [goose]] = await Promise.all([scanSkills(), scanAgents()])

  // Assert
  const inList = skills.filter((skill) =>
    skill.symlinks.some(
      (link) => link.agentId === 'goose' && link.status !== 'missing',
    ),
  )
  expect(inList.map((skill) => skill.name).sort()).toEqual(['copied', 'linked'])
  expect(goose).toMatchObject({ skillCount: 1, localSkillCount: 1 })
})
