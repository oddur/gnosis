import type { BrowserWindow, WebContents } from 'electron';
import { workspaceShortcut } from '../lib/workspace-tabs';

/**
 * Sends the workspace shortcuts (⌘W, ⌘T, ⌘1–9 and the rest of `workspaceShortcut`) pressed in `source` to `page`'s tab
 * strip, and keeps them from the native menu: its Close Window would otherwise take ⌘W.
 */
export function forwardWorkspaceShortcuts(source: WebContents, page: WebContents) {
  source.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const action = workspaceShortcut({
      key: input.key,
      ctrlKey: input.control,
      metaKey: input.meta,
      altKey: input.alt,
      shiftKey: input.shift,
      isComposing: input.isComposing,
      repeat: input.isAutoRepeat,
    });
    if (action === undefined) return;
    event.preventDefault();
    if (!page.isDestroyed()) page.send('workspace-shortcut', action);
  });
}

/** Prevent native Close Window from consuming Cmd/Ctrl+W before the tab strip. */
export function attachWorkspaceShortcuts(window: BrowserWindow) {
  forwardWorkspaceShortcuts(window.webContents, window.webContents);
}
