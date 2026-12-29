import { expect } from '@playwright/test'

/**
 * Assert the IRON RULE refusal returned by `removeAllFromAgent` when
 * `isSharedAgentPath` short-circuits the handler: nothing removed, and the
 * reviewed folder named as the one failure, with the refusal copy.
 *
 * Centralizing the assertion means a wording change in `skills.ts` only
 * needs to update one regex literal. Without this, three IRON RULE specs
 * would each silently pass on a copy drift unless every match string was
 * audited.
 *
 * Takes the structured-clone shape rather than `RemoveAllFromAgentResult`
 * itself: `page.evaluate` round-trips the value out of the renderer, which
 * erases the `AbsolutePath` brand. Mirrors how `E2EFilesystemIdentity` is
 * redeclared in the specs for the same reason.
 *
 * @example
 * const result = await appWindow.evaluate(...)
 * expectIronRuleRefusal(result)
 */
export function expectIronRuleRefusal(result: {
  removed: unknown[]
  failed: Array<{ path: string; message: string }>
}): void {
  expect(result.removed).toEqual([])
  expect(result.failed).toHaveLength(1)
  expect(result.failed[0].message).toMatch(
    /Refusing to delete a shared skills folder/,
  )
}
