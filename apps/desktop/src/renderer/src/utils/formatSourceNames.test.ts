import { describe, expect, test } from 'vitest'

import type { SourceKey } from '@/renderer/src/redux/slices/uiSlice'
import { repositoryId } from '@/shared/types'

import { formatAllSourceNames, formatSourceNames } from './formatSourceNames'

const A = repositoryId('a/one')
const B = repositoryId('b/two')
const C = repositoryId('c/three')
const D = repositoryId('d/four')

describe('formatSourceNames', () => {
  test.each<{ sources: SourceKey[]; text: string }>([
    { sources: [A], text: 'a/one' },
    { sources: ['Local'], text: 'Local' },
    { sources: ['Local', A], text: 'a/one and Local' },
    { sources: [A, B, C], text: 'a/one, b/two, and c/three' },
    { sources: ['Local', A, B], text: 'a/one, b/two, and Local' },
    { sources: [A, B, C, D], text: '4 repos' },
    { sources: [A, 'Local', B, C], text: '3 repos and Local' },
  ])('writes "$text" for $sources', ({ sources, text }) => {
    // Act
    const formatted = formatSourceNames(sources)

    // Assert
    expect(formatted).toBe(text)
  })

  test('uses the caller wording for the repository count and keeps Local out of it', () => {
    // Act
    const formatted = formatSourceNames(
      [A, B, C, 'Local'],
      (count) => `the ${count} excluded repositories`,
    )

    // Assert
    expect(formatted).toBe('the 3 excluded repositories and Local')
  })
})

test('the full list names every source however many there are', () => {
  // Act
  const formatted = formatAllSourceNames([A, 'Local', B, C, D])

  // Assert
  expect(formatted).toBe('a/one, b/two, c/three, d/four, and Local')
})
