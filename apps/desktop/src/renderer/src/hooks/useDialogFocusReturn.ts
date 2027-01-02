import { useRef } from 'react'
import { match, P } from 'ts-pattern'

import type { DialogContent } from '@/renderer/src/components/ui/dialog'

type DialogFocusHandlers = Required<
  Pick<
    React.ComponentProps<typeof DialogContent>,
    'onOpenAutoFocus' | 'onCloseAutoFocus'
  >
>

/** The opener of a dialog that closed while the next one was already open. */
let handedOnOpener: HTMLElement | null = null

/** What a menu without a button of its own was opened from, see {@link setMenuOpener}. */
const menuOpeners = new WeakMap<Element, HTMLElement>()

/**
 * Names the control a menu belongs to when it has no button. {@link SkillItem} opens
 * its menu with Shift-F10 from any control of the card, and a dialog opened from an
 * item has to give the focus back to that control.
 * @param menu - The `role="menu"` element.
 * @param opener - The control that had the focus.
 * @example setMenuOpener(menuContent, bookmarkButton)
 */
export function setMenuOpener(menu: Element, opener: HTMLElement): void {
  menuOpeners.set(menu, opener)
}

/**
 * Give the keyboard focus back to what opened a dialog. Radix does this only for
 * a `DialogTrigger`; a dialog opened from Redux has none and would leave the
 * focus on `<body>`. Each such dialog spreads the result on its `DialogContent`.
 * @returns Handlers that remember the opener and focus it on close, or
 * `#main-content` when the opener is gone or cannot take the focus.
 * @example
 * const focusReturn = useDialogFocusReturn()
 * <DialogContent {...focusReturn}>
 */
export function useDialogFocusReturn(): DialogFocusHandlers {
  const openerRef = useRef<HTMLElement | null>(null)

  return {
    onOpenAutoFocus: (): void => {
      handedOnOpener = null
      openerRef.current = findOpener(document.activeElement)
    },
    onCloseAutoFocus: (event): void => {
      event.preventDefault()
      const opener = openerRef.current ?? handedOnOpener
      openerRef.current = null
      // The next dialog keeps the focus, and returns it when it closes.
      // isOutsideOpenDialog(opener) is boolean.
      return match(isOutsideOpenDialog(opener))
        .with(true, () => {
          handedOnOpener = opener
          return
        })
        .with(false, () => {
          handedOnOpener = null
          if (opener !== null && takesFocus(opener))
            focusMainWhenRemoved(opener)
          else focusMain()
        })
        .exhaustive()
    },
  }
}

/**
 * The control to go back to, for the element that had the focus when a dialog opened.
 * @param active - `document.activeElement` at that moment.
 * @returns
 * - the Tree, for anything inside it: it owns the arrow keys
 * - the button of the menu, for a menu item: the menu is gone when the dialog closes
 * - the control named with {@link setMenuOpener}, for a menu without a button
 * - null for `<body>`, for example when the dialog before this one just closed
 */
function findOpener(active: Element | null): HTMLElement | null {
  const menu = active?.closest('[role="menu"]')
  const menuButtonId = menu?.getAttribute('aria-labelledby')
  const namedOpener = menu && menuOpeners.get(menu)
  // menuButtonId is string | null | undefined.
  const buttonOpener = match(menuButtonId)
    .with(P.nullish, '', () => active)
    .with(P.string, (menuButtonId) => document.getElementById(menuButtonId))
    .exhaustive()
  const opener = namedOpener ?? buttonOpener
  const target = opener?.closest('[role="tree"]') ?? opener
  return target instanceof HTMLElement && target !== document.body
    ? target
    : null
}

/** True while a dialog is open that does not hold the opener. */
function isOutsideOpenDialog(opener: HTMLElement | null): boolean {
  const openDialogs = [
    ...document.querySelectorAll('[role="dialog"][data-state="open"]'),
  ]
  return (
    openDialogs.length > 0 &&
    !openDialogs.some((dialog) => dialog.contains(opener))
  )
}

/** Focus an element, and tell whether it took it: a disabled or removed one does not. */
function takesFocus(element: HTMLElement): boolean {
  element.focus({ preventScroll: true })
  return document.activeElement === element
}

/**
 * Focus the list area, which is always there. For a dialog or a menu whose opener is
 * gone or cannot take the focus.
 * @example focusMain()
 */
export function focusMain(): void {
  document.getElementById('main-content')?.focus({ preventScroll: true })
}

/**
 * Watch the opener while it has the focus. The rescan after an action can remove
 * it a moment later, and the focus would fall to `<body>` after all.
 */
function focusMainWhenRemoved(opener: HTMLElement): void {
  const observer = new MutationObserver(() => {
    if (opener.isConnected && document.activeElement === opener) return
    observer.disconnect()
    // Another control may have taken the focus already.
    if (document.activeElement === document.body) focusMain()
  })
  observer.observe(document.body, { childList: true, subtree: true })
}
