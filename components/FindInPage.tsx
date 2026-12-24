import { useEffect } from 'react';
import { createFindController, findStore } from '../lib/find-controller';
import { findShortcut, type FindKeyAction } from '../lib/find-in-page';
import { isMac } from '../lib/platform';
import { registerSettled } from '../lib/test-settled';

/**
 * Find on this screen (⌘F, Ctrl+F on Windows and Linux; lib/find-in-page.ts). Renders nothing: the bar is its own view
 * over the window (src/find-bar.ts). Main takes the keys from every frame of the page (an interactive explanation's
 * iframe too) and sends them here; the page's own listener covers a page without main's (a browser fixture). Main
 * keeps a key it takes from the page, so the two never both run. This also runs the searches for the bar.
 */
export function FindInPage() {
  useEffect(() => {
    const api = window.electronAPI.find;
    // Browser fixtures answer any missing method with a stub function; only the real API has the methods.
    if (typeof api?.onCommand !== 'function') return;
    const dark = () => document.documentElement.classList.contains('dark');
    const controller = createFindController(api, { dark });
    const run = (action: FindKeyAction) => {
      if (action === 'open') {
        api.open(dark());
        controller.open();
      } else controller.step(action === 'next');
    };
    const keydown = (event: KeyboardEvent) => {
      // xterm draws to a canvas the find cannot read; on Windows and Linux Ctrl+F is the shell's key there.
      const inTerminal = event.composedPath().some((target) => target instanceof Element && target.classList.contains('xterm'));
      const action = findShortcut(event, { mac: isMac(), open: controller.isOpen(), inTerminal });
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      run(action);
    };
    // Capture on the window: before any part of the page can take the key, ⇧⌘G's regenerate shortcut included.
    window.addEventListener('keydown', keydown, { capture: true });
    const stopCommands = api.onCommand((command) => controller.command(command));
    const stopResults = api.onResult((result) => controller.result(result));
    const stopKeys = api.onKey(run);
    const stopSettled = registerSettled('find', () => controller.settled());
    return () => {
      window.removeEventListener('keydown', keydown, { capture: true });
      stopCommands();
      stopResults();
      stopKeys();
      stopSettled();
      if (controller.isOpen()) controller.command({ type: 'close' });
      findStore.set(undefined);
    };
  }, []);
  return null;
}
