import type { Preferences } from './types';
import { startupPreferences } from './startup-preferences';
import { terminalFontSettings, zoomedSize, type TerminalFontSettings, type TerminalZoom } from './terminal-font';

/**
 * The terminal font this window draws with (lib/terminal-font.ts). Settings changes it at once; a save in any window
 * reaches it through `gnosis-preferences-changed`; ⌘+ / ⌘− / ⌘0 in a terminal change the size and save it.
 */
let current: TerminalFontSettings | undefined;
const listeners = new Set<() => void>();
let listening = false;
let saving: Promise<unknown> = Promise.resolve();

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('gnosis-preferences-changed', (event) => {
    const prefs = (event as CustomEvent<Preferences | undefined>).detail;
    if (prefs) setTerminalFont(terminalFontSettings(prefs));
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

/** A zoom key in a terminal: the size changes in every terminal now, and is saved as the terminal font size. */
export function zoomTerminalFont(zoom: TerminalZoom) {
  const font = currentTerminalFont();
  const size = zoomedSize(font.size, zoom);
  if (size === font.size) return;
  setTerminalFont({ ...font, size });
  saving = saving
    .then(async () => {
      const prefs = await window.electronAPI.loadPreferences();
      const latest = currentTerminalFont();
      await window.electronAPI.savePreferences({ ...prefs, terminalFont: { ...prefs.terminalFont, size: latest.size } });
    })
    .catch(() => {});
}
