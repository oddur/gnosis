import { isRegenerateShortcut } from './explanation-regenerate';
import { isShortcutSuppressed } from './use-keyboard-shortcuts';

/**
 * Whether ⌘⇧G (Ctrl+Shift+G) opens "Regenerate with different settings…" (src/pages/ReviewPage.tsx). Never while
 * typing in a field or composing with an IME, from inside a dialog, menu or combobox, or while one of them is open
 * on the page: they own their keys, and the setup it opens is a dialog.
 */
export function regenerateShortcutFires(event: KeyboardEvent, mac: boolean, root: ParentNode = document): boolean {
  if (event.repeat || !isRegenerateShortcut(event, mac) || isShortcutSuppressed(event)) return false;
  return !root.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"][aria-expanded="true"]');
}
