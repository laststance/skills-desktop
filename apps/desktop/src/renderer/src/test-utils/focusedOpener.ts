import { onTestFinished } from 'vitest'

/**
 * Add a focused button to the page, in place of the control that opens a dialog.
 * The tests of the dialogs call it before the dialog opens; it goes away with the test.
 * @returns The button, to check that it has the focus again.
 * @example
 * const opener = focusedOpener()
 */
export function focusedOpener(): HTMLButtonElement {
  const opener = document.createElement('button')
  opener.textContent = 'Open the dialog'
  document.body.append(opener)
  onTestFinished(() => opener.remove())
  opener.focus()
  return opener
}
