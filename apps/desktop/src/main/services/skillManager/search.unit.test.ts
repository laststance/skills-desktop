import { afterEach, describe, expect, test, vi } from 'vitest'

import { searchSkills } from './search'

/**
 * Direct unit tests for {@link searchSkills}: the IPC-level suites mock the
 * search module wholesale, so the response mapping — sanitization, installs
 * descending sort, owner/repo rejection, and rank assignment — otherwise has
 * no coverage at all.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('searchSkills', () => {
  test('maps results sorted by installs descending with sequential ranks', async () => {
    // Arrange — the API returns entries out of order; the CLI-compatible
    // contract sorts by installs descending and ranks from 1.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          skills: [
            {
              name: 'beta',
              id: 'acme/beta',
              source: 'acme/beta-repo',
              installs: 5,
            },
            {
              name: 'alpha',
              id: 'acme/alpha',
              source: 'acme/alpha-repo',
              installs: 50,
            },
          ],
        }),
      ),
    )

    // Act
    const results = await searchSkills('alpha')

    // Assert — alpha outranks beta despite arriving second; ranks renumber.
    expect(results.map((r) => [r.rank, r.name, r.repo])).toEqual([
      [1, 'alpha', 'acme/alpha-repo'],
      [2, 'beta', 'acme/beta-repo'],
    ])
    expect(results[0]?.installCount).toBe(50)
    expect(results[1]?.installCount).toBe(5)
    expect(results[0]?.url).toBe('https://skills.sh/acme/alpha')
  })

  test('rejects entries whose repo, name, or slug would be unsafe to install or link', async () => {
    // Arrange — one valid entry plus three rejected shapes: a repo that is
    // not owner/repo, a name with spaces, and a slug with characters that
    // must never join a URL path verbatim.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          skills: [
            {
              name: 'good',
              id: 'acme/good',
              source: 'acme/skills',
              installs: 3,
            },
            {
              name: 'badrepo',
              id: 'acme/badrepo',
              source: 'not a repo',
              installs: 99,
            },
            {
              name: 'has space',
              id: 'acme/space',
              source: 'acme/skills',
              installs: 98,
            },
            {
              name: 'badslug',
              id: 'evil%slug',
              source: 'acme/skills',
              installs: 97,
            },
          ],
        }),
      ),
    )

    // Act
    const results = await searchSkills('anything')

    // Assert — only the valid entry survives and it takes rank 1: rejected
    // entries must not consume rank positions.
    expect(results.map((r) => r.name)).toEqual(['good'])
    expect(results[0]?.rank).toBe(1)
  })

  test('falls back to the slug as the repo token when source is missing', async () => {
    // Arrange — the CLI prints `source || slug`; entries without a source
    // install by their slug when it is itself a valid owner/repo token.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          skills: [{ name: 'alpha', id: 'acme/alpha', installs: 0 }],
        }),
      ),
    )

    // Act
    const results = await searchSkills('alpha')

    // Assert — installs 0 omits the count entirely rather than showing zero.
    expect(results).toHaveLength(1)
    expect(results[0]?.repo).toBe('acme/alpha')
    expect(results[0]?.installCount).toBeUndefined()
  })

  test('throws a network failure instead of returning an empty list', async () => {
    // Arrange — a DNS-level failure must surface as an error state in the UI,
    // never as "no skills exist".
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed')
      }),
    )

    // Act / Assert
    await expect(searchSkills('alpha')).rejects.toThrow(
      'could not reach skills.sh',
    )
  })

  test('throws on an HTTP error status with the status code in the message', async () => {
    // Arrange
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({}, 503)),
    )

    // Act / Assert
    await expect(searchSkills('alpha')).rejects.toThrow('HTTP 503')
  })

  test('throws when the response body is not readable JSON', async () => {
    // Arrange
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not json at all', { status: 200 })),
    )

    // Act / Assert
    await expect(searchSkills('alpha')).rejects.toThrow('unreadable response')
  })

  test('treats a missing skills array as an empty result set', async () => {
    // Arrange — a well-formed envelope without the array carries no rows.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({})),
    )

    // Act / Assert
    await expect(searchSkills('alpha')).resolves.toEqual([])
  })
})
