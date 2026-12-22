/**
 * The platform the renderer runs on, read at call time. The main window's preload exposes it as
 * `window.electronAPI.platform`. A page without that API (a fixture page that renders components on their own, or Node
 * unit tests) must not crash on a module-level read, so the page's own navigator stands in. Node, or a platform the
 * navigator does not name, reports ''.
 */
export function rendererPlatform(): NodeJS.Platform | '' {
  if (typeof window === 'undefined') return '';
  // Typed as always present, which holds only where the preload ran.
  const fromPreload = (window as { electronAPI?: Partial<Window['electronAPI']> }).electronAPI?.platform;
  if (fromPreload) return fromPreload;
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (/Macintosh/.test(agent)) return 'darwin';
  if (/Windows/.test(agent)) return 'win32';
  if (/Linux/.test(agent)) return 'linux';
  return '';
}

/** True on macOS, where ⌘ is the primary modifier; false elsewhere and in Node tests. */
export const isMac = () => rendererPlatform() === 'darwin';
