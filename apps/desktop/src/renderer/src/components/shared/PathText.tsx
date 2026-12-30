import type React from 'react'

/**
 * A full path whose last part stands out. It wraps after a slash and is never
 * cut, because the exact path is what the user opened the dialog for. A single
 * part breaks inside only when it is wider than the whole line.
 * @param props - Absolute path, or a skill name when no path is known.
 * @returns Monospaced text.
 * @example <PathText path="/Users/me/.cursor/skills/task" />
 */
export const PathText = function PathText({
  path,
}: {
  path: string
}): React.ReactElement {
  // The first slash stays with the first folder, or it could end a line alone.
  const parts = path.match(/^\/?[^/]*\/?|[^/]+\/?|\//g) ?? []
  return (
    <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {parts.map((part, depth) => (
        // An inline block keeps a part on one line; text would also break after
        // each hyphen of a skill name.
        <span
          // Two folders of a path can share a name, but never a depth.
          // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- a path never reorders its folders.
          key={depth}
          className={
            depth === parts.length - 1
              ? 'inline-block max-w-full text-foreground'
              : 'inline-block max-w-full'
          }
        >
          {part}
        </span>
      ))}
    </span>
  )
}
