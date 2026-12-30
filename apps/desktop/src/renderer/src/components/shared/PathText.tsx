import type React from 'react'
import { Fragment } from 'react'

/**
 * A full path whose last part stands out. It wraps after a slash and is never
 * cut, because the exact path is what the user opened the dialog for.
 * @param props - Absolute path, or a skill name when no path is known.
 * @returns Monospaced text.
 * @example <PathText path="/Users/me/.cursor/skills/task" />
 */
export const PathText = function PathText({
  path,
}: {
  path: string
}): React.ReactElement {
  const folders = path.split('/')
  const name = folders.pop()
  return (
    <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {folders.map((folder, depth) => (
        // Two folders of a path can share a name, but never a depth.
        // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- a path never reorders its folders.
        <Fragment key={depth}>
          {folder}/<wbr />
        </Fragment>
      ))}
      <span className="text-foreground">{name}</span>
    </span>
  )
}
