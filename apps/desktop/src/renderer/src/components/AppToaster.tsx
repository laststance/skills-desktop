import type React from 'react'
import { Toaster } from 'sonner'
import { match } from 'ts-pattern'

import { cn } from '@/renderer/src/lib/utils'
import { useAppSelector } from '@/renderer/src/redux/hooks'

/**
 * Per-element class names for sonner toasts. Wires shadcn theme tokens
 * (--popover, --primary, etc.) into sonner's per-slot hooks so toasts visually
 * match the rest of the app — popover-style surface, themed action button,
 * themed border — while inheriting sonner's default border-radius/padding/layout.
 *
 * Pre-fix the Toaster passed `toastOptions.className` (a single string),
 * styling the outer container with fixed slate colors and white text.
 * That clobbered sonner's themed tokens but left the action button and the
 * countdown row untouched, so the `Undo` button rendered as a generic
 * light-grey pill and the `2s` countdown sat unaligned. `classNames` exposes
 * per-slot hooks that match sonner's internal layout, fixing both.
 *
 * Direct (non-group-prefixed) Tailwind tokens are used because this project is
 * on Tailwind v4: the legacy shadcn pattern `group-[.toaster]:bg-popover`
 * relies on v3's arbitrary-class group selector and will silently no-op here.
 *
 * `rounded-lg` and `shadow-lg` win against sonner's defaults because sonner
 * does not set its own border-radius/box-shadow on `data-styled="true"`. The
 * surface color is driven by sonner's CSS variables (`--normal-bg`,
 * `--normal-text`, `--normal-border`) — see `toasterStyle` below — because
 * sonner's `[data-sonner-toast][data-styled="true"]` rule outranks a plain
 * `.bg-popover` utility on specificity, so the variable override is the only
 * route that survives.
 */
const toastClassNames = {
  toast: 'rounded-lg shadow-lg',
  title: 'text-popover-foreground',
  description: 'text-muted-foreground',
  actionButton: 'bg-primary text-primary-foreground hover:bg-primary/90',
  cancelButton: 'bg-muted text-muted-foreground hover:bg-muted/80',
  // Theme sonner's built-in close button with shadcn popover tokens so it
  // inherits the popover surface in both light/dark modes — sonner's default
  // light/dark borders look pasted-on against our OKLCH background. The `!`
  // utilities outrank sonner's own 20px size and its black focus ring, so the
  // button shows the same ring as every other button.
  closeButton:
    'size-6! bg-popover text-muted-foreground border-border hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2! focus-visible:ring-ring!',
} as const

const toastOptions = {
  classNames: toastClassNames,
  // Room for the close button: 8px inset + 24px button + 8px gap.
  style: { paddingRight: '40px' },
} satisfies React.ComponentProps<typeof Toaster>['toastOptions']

/**
 * Inline style on the Toaster itself. Sonner reads `--normal-bg` /
 * `--normal-border` / `--normal-text` off the toaster root and forwards them
 * into its own `[data-sonner-toast][data-styled="true"]` rule, so re-pointing
 * those variables at our shadcn tokens gives the surface the right popover
 * color in both light and dark mode without resorting to `!important` or the
 * `unstyled` escape hatch (which would force us to recreate sonner's entire
 * default layout).
 *
 * The `--toast-close-button-*` overrides seat the built-in × inside the toast,
 * 8px from its top right corner, instead of letting it overhang the top left one
 * (sonner's default), where it would cover the status icon. Sonner pins the
 * close button to `top: 0`, so we use the transform variable to provide the
 * matching 8px vertical inset.
 *
 * `--width: 312px` overrides sonner's hard-coded `TOAST_WIDTH = 356px`
 * default (set inline on the toaster root in sonner's `index.mjs`, then read
 * by `[data-sonner-toast][data-styled="true"] { width: var(--width) }`). User
 * `style` is spread AFTER sonner's defaults, so this override wins. 312px is
 * narrow enough to remove the dead whitespace sonner's 356px default left to
 * the right of the UndoToast's short summary line, while staying wide enough
 * to fit the longest "Restoring N skills…" label without wrapping, and is a
 * multiple of 4 so it sits on the project's 4px base grid alongside the 8px
 * close-button insets. A fixed value (rather than `fit-content`) keeps the
 * toast width stable across summary lengths, so the close button and Undo
 * button do not shift horizontally as the countdown re-renders. Centering
 * bugs reported in sonner #67/#678 only apply to `position="*-center"` — we
 * use `bottom-right`, which stays anchored to the right edge regardless of
 * width.
 */
const toasterStyle: React.CSSProperties & Record<`--${string}`, string> = {
  '--normal-bg': 'var(--popover)',
  '--normal-text': 'var(--popover-foreground)',
  '--normal-border': 'var(--border)',
  '--toast-close-button-start': 'unset',
  '--toast-close-button-end': '8px',
  '--toast-close-button-transform': 'translate(0, 8px)',
  '--width': '312px',
}

/**
 * Below the `z-50` of dialogs. Sonner's own value sits above everything, so its
 * toasts would cover the footer of `DeletedItemsDialog` without taking clicks:
 * a modal dialog turns pointer events off for the rest of the page.
 */
const toasterBelowDialogStyle: React.CSSProperties = {
  ...toasterStyle,
  zIndex: 40,
}

/**
 * Shares themed, opaque notifications between the main and Settings window roots.
 * It gives every toast its close button, so a toast call never sets one.
 * @param isAboveDialog - True while the details modal is open. An open modal
 * turns off pointer events for the whole page, and the Undo of a delete lasts
 * only a few seconds, so the toasts take them back. Other dialogs ask for a
 * decision and keep blocking toasts.
 * @param isBelowDialog - True while `DeletedItemsDialog` is open. Its toast stays
 * behind it, and takes clicks again once the list closes.
 * @returns The window-local Sonner host, including errors from settings persistence.
 * @example <AppToaster />
 */
export function AppToaster({
  isAboveDialog = false,
  isBelowDialog = false,
}: {
  isAboveDialog?: boolean
  isBelowDialog?: boolean
}): React.ReactElement {
  const mode = useAppSelector((state) => state.theme.mode)
  return (
    <Toaster
      position="bottom-right"
      theme={mode}
      closeButton
      className={cn(
        'toaster group opaque-surface',
        isAboveDialog && 'pointer-events-auto',
      )}
      // isBelowDialog is boolean.
      style={match(isBelowDialog)
        .with(true, () => toasterBelowDialogStyle)
        .with(false, () => toasterStyle)
        .exhaustive()}
      toastOptions={toastOptions}
    />
  )
}
