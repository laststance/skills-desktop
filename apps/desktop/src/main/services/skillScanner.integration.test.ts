import {
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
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
  ).toEqual([
    ['broken', join(source, 'broken'), undefined],
    ['Linked skill', join(source, 'linked'), 'symlink'],
  ])
  expect(stats.skillCount).toBe(1)
  expect(cleanup.toCreate).toBe(0)
  expect(readlinkSync(join(source, 'linked'))).toBe('../../checkout')
})

// protects=a dead link in ~/.agents/skills reaches the Orphan list; fails_when=the scan drops it, or it raises the skill count; no_claim=nothing about cleanup, and the home folder is a temporary one
test('a link in the source folder whose target is gone is an orphan and leaves the skill count alone', async () => {
  // Arrange
  installFixture(source, 'real', 'Real')
  symlinkSync(join(home, 'gone'), join(source, 'dead'))

  // Act
  const [skills, stats] = await Promise.all([scanSkills(), getSourceStats()])

  // Assert
  const orphans = skills.filter((skill) => skill.isOrphan)
  expect(orphans).toHaveLength(1)
  expect(orphans[0]).toMatchObject({
    name: 'dead',
    isSource: false,
    path: join(source, 'dead'),
    symlinkCount: 0,
    symlinks: [{ agentId: 'goose', status: 'missing' }],
    brokenSourceLink: {
      linkPath: join(source, 'dead'),
      targetPath: join(home, 'gone'),
    },
  })
  expect(stats.skillCount).toBe(1)
})

// protects=the scan skips agents without a skills folder, and a folder that is itself a link is not one of them; fails_when=such an agent counts as not installed and its skills look unlinked; no_claim=how long the scan takes
test('a skill counts as linked for an agent whose skills folder is a link', async () => {
  // Arrange
  installFixture(source, 'review', 'Review')
  const dotfiles = join(home, 'dotfiles', 'goose-skills')
  mkdirSync(dotfiles, { recursive: true })
  symlinkSync(join(source, 'review'), join(dotfiles, 'review'))
  rmSync(agent, { recursive: true })
  symlinkSync(dotfiles, agent)

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills).toHaveLength(1)
  expect(skills[0]).toMatchObject({
    symlinkCount: 1,
    symlinks: [{ agentId: 'goose', status: 'valid', isLocal: false }],
  })
})

// protects=an agent that is not installed still has its slot, so the skill can be added to it; fails_when=skipping its missing folder also drops the slot; no_claim=the Add dialog itself
test('a skill keeps a free slot for an agent that is not installed', async () => {
  // Arrange
  installFixture(source, 'review', 'Review')
  rmSync(agent, { recursive: true })

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills).toHaveLength(1)
  expect(skills[0]).toMatchObject({
    symlinkCount: 0,
    symlinks: [
      {
        agentId: 'goose',
        status: 'missing',
        isLocal: false,
        linkPath: join(agent, 'review'),
      },
    ],
  })
})

// protects=one row lists the source link and the agent link, so one cleanup can take both; fails_when=the row knows only the agent link; no_claim=the removal itself
test('an agent link to a dead source link shares its orphan row', async () => {
  // Arrange
  symlinkSync(join(home, 'gone'), join(source, 'dead'))
  symlinkSync(join(source, 'dead'), join(agent, 'dead'))

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills).toHaveLength(1)
  expect(skills[0]).toMatchObject({
    name: 'dead',
    isOrphan: true,
    symlinks: [
      {
        agentId: 'goose',
        status: 'broken',
        linkPath: join(agent, 'dead'),
        targetPath: join(source, 'dead'),
      },
    ],
    brokenSourceLink: { linkPath: join(source, 'dead') },
  })
})

// protects=a usable skill is never called an orphan because of a dead link with its name, and the link is still reported; fails_when=the row turns into an orphan or the link is lost in the merge; no_claim=what the dashboard shows
test('a dead source link beside a real agent folder of the same name is reported on that usable skill', async () => {
  // Arrange
  symlinkSync(join(home, 'gone'), join(source, 'dead'))
  installFixture(agent, 'dead', 'Readable title')

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills).toHaveLength(1)
  expect(skills[0]).toMatchObject({
    name: 'Readable title',
    isOrphan: false,
    path: join(agent, 'dead'),
    symlinks: [{ agentId: 'goose', status: 'valid', isLocal: true }],
    brokenSourceLink: { linkPath: join(source, 'dead') },
  })
})

// protects=Skill Stats does not count a local folder as linked; fails_when=a dead link with the name of the folder raises its link count; no_claim=how the widget shows the count
test('a dead source link does not make a local folder of the same name count as linked', async () => {
  // Arrange
  symlinkSync(join(home, 'gone'), join(source, 'dead'))
  installFixture(agent, 'dead', 'Local')

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills).toHaveLength(1)
  expect(skills[0]).toMatchObject({ name: 'Local', symlinkCount: 0 })
})

// protects=one link on disk is one broken link in the app; fails_when=it is listed for the agent and again for the source folder; no_claim=several agents that share one folder, each keeps its own slot
test('an agent folder that is a link to the source folder reports a dead link once', async () => {
  // Arrange
  rmSync(agent, { recursive: true })
  symlinkSync(source, agent)
  symlinkSync(join(home, 'gone'), join(source, 'dead'))

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills).toHaveLength(1)
  expect(skills[0]).toMatchObject({
    name: 'dead',
    isOrphan: true,
    symlinks: [{ status: 'broken', linkPath: join(agent, 'dead') }],
  })
  expect(skills[0].brokenSourceLink).toBeUndefined()
})

// protects=the files of a linked skill come from where the link leads; fails_when=the path shown and read is another folder, so the skill has no description; no_claim=links without `..`
test('a skill linked through a linked folder shows its own files', async () => {
  // Arrange
  mkdirSync(join(home, 'other', 'inner'), { recursive: true })
  installFixture(join(home, 'other'), 'task', 'Task')
  mkdirSync(join(home, 'base'))
  symlinkSync(join(home, 'other', 'inner'), join(home, 'base', 'alias'))
  symlinkSync(`${home}/base/alias/../task`, join(agent, 'task'))

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills).toHaveLength(1)
  expect(skills[0]).toMatchObject({
    name: 'task',
    description: 'A QA fixture',
    path: join(realpathSync(home), 'other', 'task'),
  })
})

// protects=a link that works is never offered for cleanup; fails_when=`..` in the link is taken off the text before the folder link in front of it is followed, as path.resolve does; no_claim=links in agent folders, they use the same check
test('a working link that goes up from inside a linked folder is not broken', async () => {
  // Arrange
  mkdirSync(join(home, 'other', 'inner'), { recursive: true })
  mkdirSync(join(home, 'other', 'data'))
  mkdirSync(join(home, 'base'))
  symlinkSync(join(home, 'other', 'inner'), join(home, 'base', 'alias'))
  symlinkSync(`${home}/base/alias/../data`, join(source, 'data'))
  installFixture(agent, 'data', 'Usable')

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills).toHaveLength(1)
  expect(skills[0]).toMatchObject({ name: 'Usable', isOrphan: false })
  expect(skills[0].brokenSourceLink).toBeUndefined()
})

// protects=only a missing target makes an orphan; fails_when=a loop, a folder without SKILL.md or a hidden link gets an orphan row that offers Delete; no_claim=folders without read rights
test('a link loop, a link to a folder without SKILL.md and a hidden link are no orphans', async () => {
  // Arrange
  symlinkSync('loop', join(source, 'loop'))
  mkdirSync(join(home, 'notes'))
  symlinkSync(join(home, 'notes'), join(source, 'notes'))
  symlinkSync(join(home, 'gone'), join(source, '.hidden'))

  // Act
  const skills = await scanSkills()

  // Assert
  expect(
    skills.map(({ name, isOrphan, isUnreadable }) => ({
      name,
      isOrphan,
      isUnreadable,
    })),
  ).toEqual([{ name: 'loop', isOrphan: false, isUnreadable: true }])
})

// protects=a bookmark finds its skill also when a dead link has the title of the skill; fails_when=the scan drops the title from the row that gets the name of its folder; no_claim=two usable skills with one title, nobody can tell which one was meant
test('a usable skill keeps its title when a dead link takes its name in the list', async () => {
  // Arrange
  installFixture(source, 'renamed-dir', 'task')
  symlinkSync(join(home, 'gone'), join(agent, 'task'))
  writeLock({ task: { source: 'demo/review', sourceType: 'github' } })

  // Act
  const skills = await scanSkills()

  // Assert
  expect(
    skills.map(({ name, title, isOrphan }) => ({ name, title, isOrphan })),
  ).toEqual([
    { name: 'renamed-dir', title: 'task', isOrphan: false },
    { name: 'task', title: undefined, isOrphan: true },
  ])
  // The lock record of an older install can have the title as its key.
  expect(skills[0].source).toBe('demo/review')
})

test('two usable skills with one title have no title to find them by', async () => {
  // Arrange
  installFixture(source, 'blue', 'task')
  installFixture(source, 'green', 'task')
  symlinkSync(join(home, 'gone'), join(agent, 'task'))

  // Act
  const skills = await scanSkills()

  // Assert
  expect(skills.map(({ name, title }) => ({ name, title }))).toEqual([
    { name: 'blue', title: undefined },
    { name: 'green', title: undefined },
    { name: 'task', title: undefined },
  ])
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
