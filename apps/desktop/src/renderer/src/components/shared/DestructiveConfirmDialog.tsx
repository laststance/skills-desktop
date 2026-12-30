import { AlertTriangle, Loader2 } from 'lucide-react'
import type React from 'react'
import { match } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { useDialogFocusReturn } from '@/renderer/src/hooks/useDialogFocusReturn'

interface DestructiveConfirmDialogProps {
  /** Whether the dialog is open */
  open: boolean
  /** Called when the user closes the dialog (cancel / backdrop / escape) */
  onClose: () => void
  /** Called when the user confirms the destructive action */
  onConfirm: () => void
  /** Where the focus goes on close. By default to what opened the dialog. */
  onCloseAutoFocus?: React.ComponentProps<
    typeof DialogContent
  >['onCloseAutoFocus']
  /** Disables buttons and shows spinner while true */
  loading: boolean
  /** Dialog title text */
  title: string
  /** Description body — supports JSX for rich formatting */
  description: React.ReactNode
  /** Label for the confirm button (default: "Remove") */
  confirmLabel?: string
  /** Label shown while loading (default: "Removing...") */
  loadingLabel?: string
  /** AlertTriangle color variant (default: "destructive") */
  iconVariant?: 'destructive' | 'warning'
}

/**
 * Shared confirmation dialog for destructive actions.
 * Standardises the AlertTriangle + Cancel/Confirm pattern used across the app.
 * @example
 * <DestructiveConfirmDialog
 *   open={!!skillToDelete}
 *   onClose={handleClose}
 *   onConfirm={handleDelete}
 *   loading={deleting}
 *   title="Delete Skill"
 *   description={<>Permanently delete <strong>{name}</strong>?</>}
 *   confirmLabel="Delete"
 *   loadingLabel="Deleting..."
 * />
 */
export const DestructiveConfirmDialog = function DestructiveConfirmDialog({
  open,
  onClose,
  onConfirm,
  onCloseAutoFocus,
  loading,
  title,
  description,
  confirmLabel = 'Remove',
  loadingLabel = 'Removing…',
  iconVariant = 'destructive',
}: DestructiveConfirmDialogProps): React.ReactElement {
  const focusReturn = useDialogFocusReturn()
  // iconVariant is 'destructive' | 'warning'.
  const iconColor = match(iconVariant)
    .with('warning', () => 'text-warning')
    .with('destructive', () => 'text-destructive')
    .exhaustive()

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent
        className="sm:max-w-100"
        onOpenAutoFocus={focusReturn.onOpenAutoFocus}
        onCloseAutoFocus={onCloseAutoFocus ?? focusReturn.onCloseAutoFocus}
      >
        <DialogHeader>
          <div className="flex items-start gap-2">
            <AlertTriangle className={`mt-0.5 h-5 w-5 shrink-0 ${iconColor}`} />
            {/* pr-6 keeps a long name out from under the close button. */}
            <DialogTitle className="min-w-0 pr-6 leading-6 [overflow-wrap:anywhere]">
              {title}
            </DialogTitle>
          </div>
          <DialogDescription asChild>
            <div>{description}</div>
          </DialogDescription>
        </DialogHeader>

        <DialogFooter className="mt-4">
          <Button variant="outline" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={onConfirm} disabled={loading}>
            {
              // loading is boolean.
              match(loading)
                .with(true, () => (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    {loadingLabel}
                  </>
                ))
                .with(false, () => confirmLabel)
                .exhaustive()
            }
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
