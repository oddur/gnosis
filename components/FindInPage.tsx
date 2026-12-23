import { useEffect } from 'react';
import { createFindController, findStore } from '../lib/find-controller';
import { findShortcut } from '../lib/find-in-page';
import { isMac } from '../lib/platform';
import { registerSettled } from '../lib/test-settled';

/**
 * Find on this screen (⌘F, Ctrl+F on Windows and Linux; lib/find-in-page.ts). Renders nothing: the bar is its own view
 * over the window (src/find-bar.ts). This listens for the keys anywhere in the window, dialogs included, and runs the
 * searches for the bar.
 */
export function FindInPage() {
  useEffect(() => {
    const api = window.electronAPI.find;
    // Browser fixtures answer any missing method with a stub function; only the real API has the methods.
    if (typeof api?.onCommand !== 'function') return;
    const dark = () => document.documentElement.classList.contains('dark');
    const controller = createFindController(api, { dark });
    const keydown = (event: KeyboardEvent) => {
      // xterm draws to a canvas the find cannot read; on Windows and Linux Ctrl+F is the shell's key there.
      const inTerminal = event.composedPath().some((target) => target instanceof Element && target.classList.contains('xterm'));
      const action = findShortcut(event, { mac: isMac(), open: controller.isOpen(), inTerminal });
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'open') {
        api.open(dark());
        controller.open();
      } else controller.step(action === 'next');
    };
    // Capture on the window: before any part of the page can take the key, ⇧⌘G's regenerate shortcut included.
    window.addEventListener('keydown', keydown, { capture: true });
    const stopCommands = api.onCommand((command) => controller.command(command));
    const stopResults = api.onResult((result) => controller.result(result));
    const stopSettled = registerSettled('find', () => controller.settled());
    return () => {
      window.removeEventListener('keydown', keydown, { capture: true });
      stopCommands();
      stopResults();
      stopSettled();
      if (controller.isOpen()) controller.command({ type: 'close' });
      findStore.set(undefined);
    };
  }, []);
  return null;
}
