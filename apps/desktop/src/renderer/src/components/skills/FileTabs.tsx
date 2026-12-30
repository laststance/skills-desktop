import * as TabsPrimitive from '@radix-ui/react-tabs'
import { FileCode, FileImage, FileText } from 'lucide-react'
import type React from 'react'
import { match } from 'ts-pattern'

import { cn } from '@/renderer/src/lib/utils'
import type { AbsolutePath, SkillFile } from '@/shared/types'

interface FileTabsProps {
  /** Pre-sorted list of previewable files (SKILL.md first, then alphabetical). */
  files: SkillFile[]
  /** Absolute path of the currently selected file, or null if none is active. */
  activeFilePath: AbsolutePath | null
}

/**
 * Horizontal scrollable tab list above the file preview.
 * Each tab shows the file's `relativePath`, so nested entries like
 * `workflows/run.md` remain distinguishable from a root-level `run.md`.
 * Overflow scrolls horizontally; the scrollbar chrome is hidden to keep the
 * bar visually quiet on skills with few files. The list must stay at its
 * container's width (no `min-w-max`) — sizing it to its content leaves
 * nothing for `overflow-x-auto` to scroll, so trailing tabs get clipped.
 *
 * Uses Radix Tabs primitives (`List` + `Trigger`) to get the WAI-ARIA tabs
 * pattern for free — roving tabindex, ArrowLeft/Right nav, Home/End,
 * `role="tab"` + `aria-selected` — without re-implementing any of it. Radix's
 * default `activationMode="automatic"` means arrow-key focus *is* a
 * selection; rapid scrubbing through tabs exercises the race guard in
 * `useCodePreview`.
 *
 * `TabsPrimitive.Root` lives in the parent (`CodePreview`) so the matching
 * `TabsPrimitive.Content` can share the same Root context and be associated
 * via `aria-labelledby`. Selection is reported to the parent through Root's
 * `onValueChange`; this component only renders the list.
 */
export const FileTabs = function FileTabs({
  files,
  activeFilePath,
}: FileTabsProps): React.ReactElement {
  return (
    <TabsPrimitive.List className="shrink-0 flex items-stretch overflow-x-auto border-b border-border bg-muted/30 scrollbar-none">
      {files.map((file) => (
        <FileTab
          key={file.path}
          file={file}
          isActive={file.path === activeFilePath}
        />
      ))}
    </TabsPrimitive.List>
  )
}

interface FileTabProps {
  file: SkillFile
  isActive: boolean
}

const FileTab = function FileTab({
  file,
  isActive,
}: FileTabProps): React.ReactElement {
  const Icon = iconForFile(file)

  return (
    <TabsPrimitive.Trigger
      value={file.path}
      className={cn(
        // shrink-0: tabs keep their natural width and overflow into the scroll area instead of compressing
        'relative flex shrink-0 items-center gap-1.5 px-3 py-2 text-xs font-mono border-r border-border/60 whitespace-nowrap transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
        // isActive is boolean.
        match(isActive)
          .with(true, () => 'bg-background text-foreground')
          .with(
            false,
            () =>
              'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
          )
          .exhaustive(),
      )}
    >
      <Icon className="w-3.5 h-3.5 shrink-0 opacity-80" />
      <span className="max-w-60 truncate">{file.relativePath}</span>
      {
        // isActive is boolean.
        match(isActive)
          .with(true, () => (
            <span
              className="absolute inset-x-0 bottom-0 h-0.5 bg-primary"
              aria-hidden
            />
          ))
          .with(false, () => null)
          .exhaustive()
      }
    </TabsPrimitive.Trigger>
  )
}

function iconForFile(file: SkillFile): typeof FileText {
  // file.previewable is FilePreviewKind.
  return match(file.previewable)
    .with('image', () => FileImage)
    .with('text', 'binary', () => {
      if (file.extension === '.md' || file.extension === '.mdx') return FileText
      return FileCode
    })
    .exhaustive()
}
