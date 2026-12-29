/**
 * Matches the open dialogs, menus and listboxes, which take the keyboard while
 * they are up. The list's Escape and ⌘A in {@link MainContent}, and the View
 * menu's Toggle Inspector in {@link useInspectorPanel}, wait until they close.
 */
export const OPEN_OVERLAY_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]'
