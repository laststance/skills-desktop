import { describe, expect, test } from 'vitest'

import { updateSkills } from './update'

/**
 * Input-validation coverage for {@link updateSkills}: the defense-in-depth
 * guards below the IPC schema reject malformed mutating requests before any
 * filesystem or network work, so these tests need no fixtures at all.
 */
describe('updateSkills input validation', () => {
  test('rejects a mutating exact update whose selection is an empty array', async () => {
    // Arrange / Act — exact mode with no names must never widen into
    // update-all because the caller dropped its selection.
    const result = await updateSkills({ exactSkills: true, skillNames: [] })

    // Assert
    expect(result.success).toBe(false)
    expect(result.results).toEqual([])
    expect(result.userMessage).toBe(
      'Mutating skill updates require a non-empty skill selection.',
    )
  })

  test('rejects a mutating update whose dryRun flag is explicitly false without a selection', async () => {
    // Arrange / Act — dryRun:false is an explicit mutation request; a missing
    // selection is a caller bug, not an update-all.
    const result = await updateSkills({ dryRun: false })

    // Assert
    expect(result.success).toBe(false)
    expect(result.userMessage).toBe(
      'Mutating skill updates require a non-empty skill selection.',
    )
  })

  test('rejects a non-array selection even in dry-run mode', async () => {
    // Arrange / Act — a scalar skillNames is malformed input no matter the
    // mode; validating it in dry runs keeps the IPC boundary honest.
    const result = await updateSkills({
      dryRun: true,
      skillNames: 'alpha' as unknown as string[],
    })

    // Assert
    expect(result.success).toBe(false)
    expect(result.userMessage).toBe(
      'Skill update names must be an array of non-empty strings.',
    )
  })

  test('rejects a selection containing empty skill names', async () => {
    // Arrange / Act — an array with empty strings is not a valid selection.
    const result = await updateSkills({ exactSkills: true, skillNames: [''] })

    // Assert
    expect(result.success).toBe(false)
    expect(result.userMessage).toBe(
      'Mutating skill updates require a non-empty skill selection.',
    )
  })
})
