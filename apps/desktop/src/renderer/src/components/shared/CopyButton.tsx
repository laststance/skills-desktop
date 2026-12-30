import { Check, Copy } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { match, P } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { COPIED_FEEDBACK_DURATION_MS } from '@/shared/constants'

/**
 * Copies a text and says `Copied` for a moment. For dialogs: a failure goes to
 * the dialog, because an open dialog blocks toasts.
 * @param props.text - What to copy, or null while there is nothing to copy.
 * @param props.failureMessage - Shown by the dialog when the copy fails.
 * @param props.onSettled - Gets the failure message, or an empty string after a
 *   copy that worked, which clears an old error.
 * @param props.size - Button size; `sm` lines up with the close button of a dialog.
 * @param props.children - The label at rest.
 * @returns An outline button.
 * @example
 * <CopyButton text={content} failureMessage="Could not copy the file" onSettled={setError}>
 *   Copy
 * </CopyButton>
 */
export const CopyButton = function CopyButton({
  text,
  failureMessage,
  onSettled,
  size,
  children,
}: {
  text: string | null
  failureMessage: string
  onSettled: (errorMessage: string) => void
  size?: 'sm'
  children: React.ReactNode
}): React.ReactElement {
  const [isCopied, setIsCopied] = useState(false)

  useCycleEffect(() => {
    // isCopied is boolean.
    return match(isCopied)
      .with(false, () => undefined)
      .with(true, () => {
        const timer = setTimeout(
          () => setIsCopied(false),
          COPIED_FEEDBACK_DURATION_MS,
        )
        return (): void => clearTimeout(timer)
      })
      .exhaustive()
  }, [isCopied])

  const handleCopy = async (): Promise<void> => {
    // text is string | null.
    return match(text)
      .with(null, async () => undefined)
      .with(P.nonNullable, async (text) => {
        try {
          await navigator.clipboard.writeText(text)
          onSettled('')
          setIsCopied(true)
        } catch {
          onSettled(failureMessage)
        }
      })
      .exhaustive()
  }

  return (
    <Button
      variant="outline"
      size={size}
      onClick={handleCopy}
      disabled={text === null}
      className="tabular-nums"
    >
      {
        // isCopied is boolean.
        match(isCopied)
          .with(true, () => <Check />)
          .with(false, () => <Copy />)
          .exhaustive()
      }
      {isCopied ? 'Copied' : children}
    </Button>
  )
}
