import { ipcMain, type BrowserWindow } from 'electron';
import { terminalZoomShortcut } from '../lib/terminal-font';

/** The windows whose focused element is a worktree terminal, as their renderers report it. */
const focused = new Set<number>();
let listening = false;

/** Whether the page `id` (a window's web contents) has a worktree terminal focused, as its renderer reports it. */
export function terminalHasFocus(id: number) {
  return focused.has(id);
}

/**
 * ⌘+ / ⌘− / ⌘0 (Control elsewhere) in a focused worktree terminal change its font size (lib/terminal-font-store.ts).
 * The app menu's page zoom has the same keys and takes them before the page sees them, so main takes them first, only
 * while a terminal has focus. Everywhere else they zoom the page as before.
 */
export function attachTerminalZoom(window: BrowserWindow) {
  if (!listening) {
    listening = true;
    ipcMain.on('terminal-focus', (event, value: unknown) => {
      if (value === true) focused.add(event.sender.id);
      else focused.delete(event.sender.id);
    });
  }
  const id = window.webContents.id;
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
    if (isMainFrame && !inPlace) focused.delete(id);
  });
  window.on('closed', () => focused.delete(id));
  // A window that loses focus reports its terminal's focus again when it comes back (focusin fires then).
  window.on('blur', () => focused.delete(id));
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !focused.has(id)) return;
    const zoom = terminalZoomShortcut(
      { key: input.key, metaKey: input.meta, ctrlKey: input.control, altKey: input.alt },
      process.platform === 'darwin'
    );
    if (!zoom) return;
    event.preventDefault();
    window.webContents.send('terminal-zoom', zoom);
  });
}
