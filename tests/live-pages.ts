/**
 * The pages the shim's exit check round-trips to (tests/electron-test-shim.ts flushPages). A page whose window is
 * closing or destroyed is left out: right after `win.destroy()` its webContents does not report destroyed yet, so a
 * round trip to it never answered and every suite that destroyed its window before app.exit waited the whole backstop
 * (2 s), then ended while that page was still being torn down. A closing page can't produce new uncaught errors the
 * suite cares about, and its console messages already sent arrive before its 'destroyed' event.
 */
export interface Page {
  isDestroyed(): boolean;
  isCrashed(): boolean;
  executeJavaScript(code: string): Promise<unknown>;
}

export function createLivePages<T extends Page>() {
  const closing = new WeakSet<T>();
  return {
    /** The page is going away: its window started to close or was destroyed, or the page itself was destroyed. */
    markClosing(page: T) {
      closing.add(page);
    },
    isClosing(page: T) {
      return closing.has(page);
    },
    /** The pages that can still answer a round trip. */
    live(pages: readonly T[]) {
      return pages.filter((page) => !closing.has(page) && !page.isDestroyed() && !page.isCrashed());
    },
  };
}

/**
 * One round trip to each live page, so what each sent before arrives first. Settles when every page answered or
 * failed, or when `backstop` settles, for a live page that hangs.
 */
export async function flushLivePages<T extends Page>(
  pages: readonly T[],
  tracker: ReturnType<typeof createLivePages<T>>,
  backstop: Promise<unknown>
) {
  await Promise.race([
    Promise.all(tracker.live(pages).map((page) => page.executeJavaScript('0').catch(() => undefined))),
    backstop,
  ]);
}
