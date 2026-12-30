import * as fs from 'fs/promises'

import { describe, expect, test, vi, beforeEach } from 'vitest'

vi.mock('fs/promises')

const mockFs = vi.mocked(fs)

import { toAbsolutePath } from '@/shared/types'

import { parseSkillMetadata } from './metadataParser'

describe('parseSkillMetadata', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('surfaces the name and description declared in frontmatter', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue(
      '---\nname: My Skill\ndescription: Does great things\n---\n# Content',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.name).toBe('My Skill')
    expect(result.description).toBe('Does great things')
  })

  test('reads the name and description of a SKILL.md saved with a byte order mark', async () => {
    // Arrange — skills CLI 1.7.2+ recognizes BOM-prefixed frontmatter, so the app must too.
    mockFs.readFile.mockResolvedValue(
      '\uFEFF---\nname: Bom Skill\ndescription: Saved with a BOM\n---\n# Content',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/bom-skill'))

    // Assert
    expect(result.name).toBe('Bom Skill')
    expect(result.description).toBe('Saved with a BOM')
  })

  test('reads the name and description of a SKILL.md saved with Windows line endings', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue(
      '---\r\nname: Windows Skill\r\ndescription: |\r\n  Saved with CRLF\r\n---\r\n# Content',
    )

    // Act
    const result = await parseSkillMetadata(
      toAbsolutePath('/skills/windows-skill'),
    )

    // Assert — no stray carriage return survives into the values.
    expect(result.name).toBe('Windows Skill')
    expect(result.description).toBe('Saved with CRLF')
  })

  test('names the skill after its directory when SKILL.md is missing', async () => {
    // Arrange
    mockFs.readFile.mockRejectedValue(new Error('ENOENT'))

    // Act
    const result = await parseSkillMetadata(
      toAbsolutePath('/skills/theme-generator'),
    )

    // Assert
    expect(result.name).toBe('theme-generator')
    expect(result.description).toBe('')
  })

  test('names the skill after its directory when frontmatter omits the name field', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue('---\ndescription: A cool skill\n---\n')

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.name).toBe('my-skill')
    expect(result.description).toBe('A cool skill')
  })

  test('leaves the description blank when frontmatter omits the description field', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue('---\nname: My Skill\n---\n')

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.name).toBe('My Skill')
    expect(result.description).toBe('')
  })

  test('falls back to the directory name when SKILL.md has no frontmatter block', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue('# Just a heading\nSome content')

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.name).toBe('my-skill')
    expect(result.description).toBe('')
  })

  test('reads metadata from the SKILL.md inside the skill directory', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue('---\nname: Test\n---\n')

    // Act
    await parseSkillMetadata(toAbsolutePath('/skills/test-skill'))

    // Assert
    expect(mockFs.readFile).toHaveBeenCalledWith(
      expect.stringMatching(/test-skill[/\\]SKILL\.md$/),
      'utf-8',
    )
  })

  test('strips surrounding single and double quotes from frontmatter values', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue(
      '---\nname: "Quoted Name"\ndescription: \'Single quoted\'\n---\n',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.name).toBe('Quoted Name')
    expect(result.description).toBe('Single quoted')
  })

  test('reads the content of a pipe (|) block-scalar description', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue(
      '---\nname: My Skill\ndescription: |\n  This is the first line\n---\n',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.description).toBe('This is the first line')
  })

  test('reads the content of a folded (>) block-scalar description', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue(
      '---\nname: My Skill\ndescription: >\n  Folded content\n---\n',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.description).toBe('Folded content')
  })

  test('strips a trailing slash before deriving the directory name fallback', async () => {
    // Arrange
    mockFs.readFile.mockRejectedValue(new Error('ENOENT'))

    // Act
    const result = await parseSkillMetadata(
      toAbsolutePath('/skills/edge-case/'),
    )

    // Assert
    expect(result.name).toBe('edge-case')
  })

  test('names the skill Unknown when given an empty path', async () => {
    // Arrange
    mockFs.readFile.mockRejectedValue(new Error('ENOENT'))

    // Act
    const result = await parseSkillMetadata(toAbsolutePath(''))

    // Assert
    expect(result.name).toBe('Unknown')
  })

  test('leaves a block-scalar description empty when the next line is another key instead of indented content', async () => {
    // Arrange
    // `description: |` is immediately followed by the `name` key (non-indented),
    // so the block scalar has no indented content line to read.
    mockFs.readFile.mockResolvedValue(
      '---\ndescription: |\nname: My Skill\n---\n',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.name).toBe('My Skill')
    expect(result.description).toBe('')
  })

  test('skips whitespace-only lines when scanning a block-scalar for content', async () => {
    // Arrange
    // After `description: |` comes a whitespace-only line (neither indented
    // content nor a new key), so the scanner skips it and continues until it
    // reaches the next non-indented key, which ends the empty block scalar.
    mockFs.readFile.mockResolvedValue(
      '---\nname: My Skill\ndescription: |\n   \nanother_field: ignored\n---\n',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.name).toBe('My Skill')
    expect(result.description).toBe('')
  })

  test.each([
    {
      form: '>-',
      frontmatter:
        'description: >-\n  Reviews a diff\n  for bugs.\n\n  Use before a merge.',
    },
    {
      form: '>+',
      frontmatter:
        'description: >+\n  Reviews a diff\n  for bugs.\n  Use before a merge.\n',
    },
    {
      form: '|-',
      frontmatter:
        'description: |-\n  Reviews a diff\n  for bugs.\n  Use before a merge.',
    },
    {
      form: '|+',
      frontmatter:
        'description: |+\n  Reviews a diff\n  for bugs.\n  Use before a merge.\n',
    },
    {
      form: '>',
      frontmatter:
        'description: >\n  Reviews a diff\n  for bugs.\n  Use before a merge.',
    },
    {
      form: '|',
      frontmatter:
        'description: |\n  Reviews a diff\n  for bugs.\n  Use before a merge.',
    },
    {
      form: '> with a comment beside it',
      frontmatter:
        'description: > # shown in the list\n  Reviews a diff\n  for bugs.\n  Use before a merge.',
    },
    {
      form: 'indented lines after the text',
      frontmatter:
        'description: Reviews a diff\n  for bugs.\n  Use before a merge.',
    },
    {
      form: 'text that starts on the next line',
      frontmatter:
        'description:\n  Reviews a diff\n  for bugs.\n  Use before a merge.',
    },
    {
      form: 'a quoted text over several lines',
      frontmatter:
        'description: "Reviews a diff\n  for bugs.\n  Use before a merge."',
    },
    {
      form: '>- with Windows line endings',
      frontmatter:
        'description: >-\r\n  Reviews a diff\r\n  for bugs.\r\n  Use before a merge.',
    },
    {
      form: '> with tabs, which YAML refuses',
      frontmatter:
        'description: >\n\tReviews a diff\n\tfor bugs.\n\tUse before a merge.',
    },
    {
      form: '> with text on the same line, which YAML refuses',
      frontmatter:
        'description: > Reviews a diff\n  for bugs.\n  Use before a merge.',
    },
    {
      form: 'text that goes on without indentation, which YAML refuses',
      frontmatter:
        'description: Reviews a diff\nfor bugs.\nUse before a merge.\n# end',
    },
    {
      form: '>- below a key that is not valid YAML',
      frontmatter:
        'argument-hint: [number] [priority]\ndescription: >-\n  Reviews a diff\n  for bugs.\n  Use before a merge.',
    },
  ])(
    'shows the whole description on one line when it is written as: $form',
    async ({ frontmatter }) => {
      // Arrange
      mockFs.readFile.mockResolvedValue(
        `---\n${frontmatter}\nlicense: MIT\n---\n# Content`,
      )

      // Act
      const result = await parseSkillMetadata(
        toAbsolutePath('/skills/my-skill'),
      )

      // Assert
      expect(result.description).toBe(
        'Reviews a diff for bugs. Use before a merge.',
      )
    },
  )

  test.each([
    { written: 'Use when: the user asks', shown: 'Use when: the user asks' },
    { written: '[TODO: say what it does]', shown: '[TODO: say what it does]' },
    { written: '{{description}}', shown: '{{description}}' },
    { written: '*Fast* reviews', shown: '*Fast* reviews' },
    { written: '@file helps', shown: '@file helps' },
    { written: '`cmd` runs', shown: '`cmd` runs' },
    { written: '!important text', shown: '!important text' },
    { written: 'Fixes issue #42 fast', shown: 'Fixes issue #42 fast' },
    { written: 'Writes C #', shown: 'Writes C #' },
    { written: 'Fixes\n  issue #42\n  fast', shown: 'Fixes issue #42 fast' },
    { written: '1.10', shown: '1.10' },
    { written: 'true', shown: 'true' },
    { written: 'null', shown: 'null' },
  ])(
    'keeps the text of a description that YAML reads as something else: $written',
    async ({ written, shown }) => {
      // Arrange
      mockFs.readFile.mockResolvedValue(
        `---\nname: my-skill\ndescription: ${written}\n---\n`,
      )

      // Act
      const result = await parseSkillMetadata(
        toAbsolutePath('/skills/my-skill'),
      )

      // Assert
      expect(result.description).toBe(shown)
    },
  )

  test.each([
    { written: "'Finds the user''s files'", shown: "Finds the user's files" },
    { written: '"Finds \\"lost\\" files"', shown: 'Finds "lost" files' },
    { written: '"\\u65E5\\u672C\\u8A9E"', shown: '日本語' },
    { written: 'Say "hello"', shown: 'Say "hello"' },
    { written: '"Finds files" # note', shown: 'Finds files' },
  ])(
    'shows quotes in a description as the author meant them: $written',
    async ({ written, shown }) => {
      // Arrange
      mockFs.readFile.mockResolvedValue(
        `---\nname: my-skill\ndescription: ${written}\n---\n`,
      )

      // Act
      const result = await parseSkillMetadata(
        toAbsolutePath('/skills/my-skill'),
      )

      // Assert
      expect(result.description).toBe(shown)
    },
  )

  test.each([
    {
      style: 'no space after the colon',
      frontmatter: 'name:My Skill\ndescription:Finds files',
    },
    {
      style: 'a space before the colon',
      frontmatter: 'name : My Skill\ndescription : Finds files',
    },
    {
      style: 'every line indented',
      frontmatter: '  name: My Skill\n  description: Finds files',
    },
    {
      style: 'only the first line indented',
      frontmatter: '  name: My Skill\ndescription: Finds files',
    },
    {
      style: 'only the second line indented',
      frontmatter: 'name: My Skill\n  description: Finds files',
    },
    {
      style: 'the same key twice, where the last one counts',
      frontmatter:
        'name: Old\nname: My Skill\ndescription: Old\ndescription: Finds files',
    },
    {
      style: 'an empty second name and description',
      frontmatter:
        'name: My Skill\ndescription: Finds files\nname: ""\ndescription: ""',
    },
    {
      style: 'block text that is not indented deeper than its key',
      frontmatter: '  name: |\n  My Skill\n  description: |\n  Finds files',
    },
  ])('still reads frontmatter written with $style', async ({ frontmatter }) => {
    // Arrange
    mockFs.readFile.mockResolvedValue(`---\n${frontmatter}\n---\n`)

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.name).toBe('My Skill')
    expect(result.description).toBe('Finds files')
  })

  test('shows the description of the skill, not one that belongs to another key', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue(
      '---\nname: My Skill\ndescription: Finds files\nmetadata:\n  description: Inner text\n---\n',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.description).toBe('Finds files')
  })

  test.each([
    { written: "'Bob''s tools'", kept: "Bob''s tools" },
    { written: '"Bob\\u0027s tools"', kept: 'Bob\\u0027s tools' },
    { written: 'my-skill # v2', kept: 'my-skill # v2' },
    { written: '>100', kept: '>100' },
    { written: '>0', kept: '>0' },
    { written: 'my-skill\nmetadata:\n  name: inner', kept: 'inner' },
  ])(
    'keeps the name a bookmark was saved with when the name is written as: $written',
    async ({ written, kept }) => {
      // Arrange
      mockFs.readFile.mockResolvedValue(
        `---\nname: ${written}\ndescription: Finds files\n---\n`,
      )

      // Act
      const result = await parseSkillMetadata(
        toAbsolutePath('/skills/my-skill'),
      )

      // Assert
      expect(result.name).toBe(kept)
    },
  )

  test('shows the name, not the block marker, when the name is on the next line', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue(
      '---\nname: >-\n  My Skill\ndescription: Finds files\n---\n',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.name).toBe('My Skill')
  })

  test('shows the whole description below an indented comment', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue(
      '---\n  # Generated metadata\nname: My Skill\ndescription: |\n  Finds files\n  in a folder\n---\n',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.description).toBe('Finds files in a folder')
  })

  test('removes both quotes of a text beside a block marker, which YAML refuses', async () => {
    // Arrange
    mockFs.readFile.mockResolvedValue(
      '---\nname: My Skill\ndescription: > "Finds files"\n---\n',
    )

    // Act
    const result = await parseSkillMetadata(toAbsolutePath('/skills/my-skill'))

    // Assert
    expect(result.description).toBe('Finds files')
  })
})
