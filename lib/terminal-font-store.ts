import type { Preferences } from './types';
import { startupPreferences } from './startup-preferences';
import { terminalFontSettings, zoomedSize, type TerminalFontSettings, type TerminalZoom } from './terminal-font';

/** Zoom keys apply at once; the size is saved once they have stopped for this long. */
export const ZOOM_SAVE_DELAY_MS = 300;

/**
 * The terminal font this window draws with (lib/terminal-font.ts). Settings changes it at once; a save in any window
 * reaches it through `gnosis-preferences-changed`; ⌘+ / ⌘− / ⌘0 in a terminal change the size and save it.
 */
let current: TerminalFontSettings | undefined;
const listeners = new Set<() => void>();
let listening = false;
/** The zoomed size not yet saved, or being saved: preferences read meanwhile carry an older size. */
let zoomed: number | undefined;
let zoomSeq = 0;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<unknown> = Promise.resolve();

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('gnosis-preferences-changed', (event) => {
    const prefs = (event as CustomEvent<Preferences | undefined>).detail;
    if (!prefs) return;
    const font = terminalFontSettings(prefs);
    setTerminalFont(zoomed === undefined ? font : { ...font, size: zoomed });
  });
  // Main takes the zoom keys before the app menu's page zoom while a terminal has focus (src/terminal-zoom.ts).
  window.electronAPI?.onTerminalZoom?.((zoom) => zoomTerminalFont(zoom));
}

/** The saved terminal font, or the defaults until preferences are read. */
export function currentTerminalFont(): TerminalFontSettings {
  listen();
  return current ?? terminalFontSettings(startupPreferences());
}

/** Applies a font to every open terminal in this window; it does not save it. */
export function setTerminalFont(next: TerminalFontSettings) {
  const before = currentTerminalFont();
  current = next;
  if (before.family === next.family && before.size === next.size && before.lineHeight === next.lineHeight) return;
  for (const listener of [...listeners]) listener();
}

export function onTerminalFontChange(listener: () => void): () => void {
  listen();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * A zoom key in a terminal: the size changes in every terminal now, and only the terminal font size is saved, once
 * the keys stop.
 */
export function zoomTerminalFont(zoom: TerminalZoom) {
  const font = currentTerminalFont();
  const size = zoomedSize(zoomed ?? font.size, zoom);
  if (size === (zoomed ?? font.size)) return;
  zoomed = size;
  const seq = ++zoomSeq;
  setTerminalFont({ ...font, size });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saving = saving
      .then(() => window.electronAPI.saveTerminalFont({ size }))
      .catch(() => {})
      .then(() => {
        // A newer press is still to be saved: its size stays the one preferences are read against.
        if (seq === zoomSeq) zoomed = undefined;
      });
  }, ZOOM_SAVE_DELAY_MS);
}
