import type React from 'react'

import type { SkillName } from '@/shared/types'

/**
 * The skills a question is about, by name, in a box that scrolls instead of
 * pushing the buttons off screen. {@link BulkConfirmDialog} and
 * {@link LockPruneDialog} show it between the question and the buttons.
 * @param names - Names in the order the user saw them.
 * @param label - Accessible name of the list.
 * @returns A list with one name per line.
 * @example <SkillNameList names={removableNames} label="Records to remove" />
 */
export const SkillNameList = function SkillNameList({
  names,
  label,
}: {
  names: readonly SkillName[]
  label: string
}): React.ReactElement {
  return (
    <ul
      aria-label={label}
      className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-3 font-mono text-xs text-foreground"
    >
      {names.map((name) => (
        <li key={name} className="[overflow-wrap:anywhere]">
          {name}
        </li>
      ))}
    </ul>
  )
}
