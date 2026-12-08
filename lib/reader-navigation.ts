/**
 * Which section the exported reader is at (components/ExplanationSnapshotView.tsx), as the Explanation tab keeps it
 * (components/ExplanationReader.tsx): an explicit index. J, K, the section buttons and links set it, and step from it,
 * whatever the page's scroll is doing; a jump's smooth scroll, content mounting on the way, or a script moving the page
 * never changes it. Only the reader's own scrolling (wheel, touch, dragging the page or its scrollbar, keys other than
 * J and K) hands it back to the page's position, which then follows every scroll. Pure, so it does not depend on when
 * scrolls start or end.
 */
export interface ReaderNav {
  index: number;
  /** jump: set by a navigation, and kept; scroll: the page's position, read on each scroll. */
  source: 'jump' | 'scroll';
}

export const navStart = (first: number): ReaderNav => ({ index: first, source: 'scroll' });

/** A navigation to a section: J, K, a section button, an outline entry, a link, a fragment. */
export const navJump = (index: number): ReaderNav => ({ index, source: 'jump' });

/** J (+1) or K (−1): from the current section, never from the page's position mid-scroll. */
export const navStep = (nav: ReaderNav, delta: number, first: number, last: number): ReaderNav =>
  navJump(Math.max(first, Math.min(last, nav.index + delta)));

/** The page scrolled, and is at section `at`: followed only once the reader has scrolled on their own. */
export const navScrolled = (nav: ReaderNav, at: number): ReaderNav =>
  nav.source === 'jump' || nav.index === at ? nav : { index: at, source: 'scroll' };

/** The reader scrolls on their own: the page's position, `at` now, takes over. */
export const navHandBack = (at: number): ReaderNav => ({ index: at, source: 'scroll' });

/**
 * Whether a key is the reader's own way of moving the page (Space, arrows, Page Down, Home, Tab…): any key but J and K,
 * a bare modifier, or a shortcut with Command, Control or Option.
 */
export const isReaderKey = (event: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }): boolean =>
  !event.metaKey && !event.ctrlKey && !event.altKey && !/^(?:[jk]|Shift|Meta|Control|Alt|CapsLock|Fn|OS)$/i.test(event.key);
