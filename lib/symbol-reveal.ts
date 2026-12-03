/**
 * Holding ⌘ (Ctrl off macOS) shows every symbol link on screen at once: links in review text underline
 * (`data-symbol-links-reveal` on the root, globals.css), and each diff underlines the names in view that go to a
 * changed symbol (components/DiffSymbolLinks.tsx). The modifier counts on its own: a shortcut such as ⌘K, which
 * presses another key while it is held, ends the reveal, so shortcuts do not flash underlines. Releasing it, or the
 * window losing focus, ends it too. Only the look changes; the keyboard and the accessibility tree do not.
 */

export const REVEAL_ATTRIBUTE = 'data-symbol-links-reveal';

let held = false;
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;

const mac = () => typeof window !== 'undefined' && window.electronAPI.platform === 'darwin';
/** The key whose press reveals links: ⌘ on macOS, Ctrl elsewhere. */
export const isRevealKey = (key: string) => key === (mac() ? 'Meta' : 'Control');

function set(next: boolean) {
  if (held === next) return;
  held = next;
  if (next) document.documentElement.setAttribute(REVEAL_ATTRIBUTE, '');
  else document.documentElement.removeAttribute(REVEAL_ATTRIBUTE);
  for (const listener of [...listeners]) listener();
}

function install() {
  const down = (event: KeyboardEvent) => {
    if (!isRevealKey(event.key)) set(false);
    else if (!event.repeat) set(true);
  };
  const up = (event: KeyboardEvent) => {
    if (isRevealKey(event.key)) set(false);
  };
  const blur = () => set(false);
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', blur);
  return () => {
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', blur);
    set(false);
  };
}

/** Whether the modifier is held on its own now. */
export const revealHeld = () => held;

/** Calls `listener` when the reveal starts or ends; the first subscriber starts listening for the key. */
export function subscribeReveal(listener: () => void): () => void {
  listeners.add(listener);
  stop ??= install();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stop?.();
      stop = undefined;
    }
  };
}
