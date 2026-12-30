import type React from 'react'
import { useState } from 'react'

import { CopyButton } from '@/renderer/src/components/shared/CopyButton'
import { PathText } from '@/renderer/src/components/shared/PathText'
import { FileContent } from '@/renderer/src/components/skills/FileContent'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { useInitialEffect } from '@/renderer/src/hooks/useInitialEffect'
import { useAppSelector } from '@/renderer/src/redux/hooks'
import { selectPreviewAppearanceSettings } from '@/renderer/src/redux/slices/settingsSlice'
import type { SkillFileRead, SkillFilesCode } from '@/shared/skillFiles'
import type { AbsolutePath } from '@/shared/types'

/**
 * Shows the skill lock, the file where the skills CLI records what it installed,
 * so nobody needs Terminal to check a source or a date. Read-only. Its button in
 * {@link SourceCard} opens it.
 * @param props.path - Where the file is, as shown below the title.
 * @param props.onCloseAutoFocus - Moves the focus back to the button.
 * @returns The dialog, at the size of the details modal.
 * @example <SkillLockDialog path={path} open={isOpen} onOpenChange={setIsOpen} onCloseAutoFocus={focusButton} />
 */
export const SkillLockDialog = function SkillLockDialog({
  path,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  path: AbsolutePath
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus: React.ComponentProps<
    typeof DialogContent
  >['onCloseAutoFocus']
}): React.ReactElement {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(45rem,calc(100vh-4rem))] w-[calc(100vw-4rem)] max-w-240 flex-col gap-0 overflow-hidden p-0"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SkillLockFile path={path} />
      </DialogContent>
    </Dialog>
  )
}

/**
 * Title, `Copy` and the text. Separate from {@link SkillLockDialog} because it
 * mounts each time the dialog opens, so every opening reads the file again.
 * @param props.path - Where the file is.
 * @returns The header and one of: loading, the reason of a failure, the text.
 */
function SkillLockFile({ path }: { path: AbsolutePath }): React.ReactElement {
  const appearance = useAppSelector(selectPreviewAppearanceSettings)
  const [read, setRead] = useState<SkillFileRead | null>(null)
  const [copyError, setCopyError] = useState('')

  useInitialEffect(() => {
    void window.electron.skills
      .readSkillLock()
      .catch(() => ({ status: 'error', code: 'unavailable' }) as const)
      .then(setRead)
  })

  return (
    <>
      <div className="flex items-start gap-4 border-b border-border p-4 pr-14">
        <div className="min-w-0 flex-1">
          <DialogTitle className="truncate leading-7 tracking-normal">
            .skill-lock.json
          </DialogTitle>
          <DialogDescription className="leading-normal">
            <PathText path={path} />
          </DialogDescription>
          <p
            role="alert"
            className="mt-1 text-sm text-destructive empty:hidden"
          >
            {copyError}
          </p>
        </div>
        <CopyButton
          text={
            read?.status === 'ready' && read.kind === 'text'
              ? read.data.content
              : null
          }
          failureMessage="Could not copy the file"
          size="sm"
          onSettled={(message) => setCopyError(message)}
        >
          Copy
        </CopyButton>
      </div>
      {read === null ? (
        <div role="status" className="p-4 text-sm text-muted-foreground">
          Loading preview…
        </div>
      ) : read.status === 'error' ? (
        <div role="alert" className="p-4 text-sm text-muted-foreground">
          {describeReadError(read.code)}
        </div>
      ) : (
        <FileContent content={read} {...appearance} />
      )}
    </>
  )
}

/**
 * Say why the skill lock is not shown, in the words of the file preview.
 * @param code - Error code of the read.
 * @returns One sentence, with the next step where there is one.
 * @example describeReadError('limit') // => 'This file exceeds the preview size limit.'
 */
function describeReadError(code: SkillFilesCode): string {
  if (code === 'missing')
    return 'This file is no longer available. Refresh to update the list.'
  if (code === 'limit') return 'This file exceeds the preview size limit.'
  return 'This file could not be read.'
}
