/**
 * Which section the exported reader is at (components/ExplanationSnapshotView.tsx), as the Explanation tab keeps it
 * (components/ExplanationReader.tsx): an explicit index. J, K, the section buttons and links set it, and step from it,
 * whatever the page's scroll is doing; a jump's smooth scroll, content mounting on the way, or a script moving the page
 * never changes it. Only the reader's own scrolling (wheel, touch, dragging the page or its scrollbar, keys other than
 * J and K) hands it back to the page's position, which then follows every scroll. Pure, so it does not depend on when
 * scrolls start or end: J and K read the page's position at the key, not from the last scroll event.
 */
export interface ReaderNav {
  index: number;
  /** jump: set by a navigation, and kept; scroll: the page's position (`index` is its last reading, a frame behind). */
  source: 'jump' | 'scroll';
}

export const navStart = (first: number): ReaderNav => ({ index: first, source: 'scroll' });

/** A navigation to a section: J, K, a section button, an outline entry, a link, a fragment. */
export const navJump = (index: number): ReaderNav => ({ index, source: 'jump' });

/**
 * The section the reader is at now. After a navigation, its section. Once handed back, the page's position read now
 * (`at`, synchronously): a scroll event, and the reading it carries, arrives a frame or more after the page moved, and on
 * a slow machine a key can come first.
 */
export const navCurrent = (nav: ReaderNav, at: () => number): number => (nav.source === 'jump' ? nav.index : at());

/**
 * J (+1) or K (−1): from the current section (`navCurrent`), never from the page's position mid-jump nor from a
 * reading a scroll event has not updated yet.
 */
export const navStep = (nav: ReaderNav, delta: number, first: number, last: number, at: () => number): ReaderNav =>
  navJump(Math.max(first, Math.min(last, navCurrent(nav, at) + delta)));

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

/** How near its end, in pixels, a scroller counts as at the end (scroll positions round to fractions of a pixel). */
const END_SLACK = 2;

/** Whether a scroller that scrolls is at, or within a rounding of, its end. */
export const atScrollEnd = (scroller: { scrollTop: number; scrollHeight: number; clientHeight: number }): boolean => {
  const end = scroller.scrollHeight - scroller.clientHeight;
  return end > 0 && scroller.scrollTop >= end - END_SLACK;
};

/**
 * The position, in document order, of the section being read: the last whose top (`top(i)`, in the viewport's
 * coordinates) has passed the reading line. At the scroller's end (`end`: the viewport's bottom then, else undefined), the
 * page can scroll no further, and a short last section never reaches the line: the last whose top shows instead. −1 when
 * none has. Binary search, so it reads only a few tops; sections are in document order.
 */
export const readingPosition = (count: number, top: (position: number) => number, line: number, end?: number): number => {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const at = top(middle);
    if (at <= line || (end !== undefined && at < end)) low = middle + 1;
    else high = middle;
  }
  return low - 1;
};
