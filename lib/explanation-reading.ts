import { atScrollEnd, readingPosition } from './reader-navigation';
import { registerSettled } from './test-settled';

/** How far below the document's top, in pixels, the reading line sits: a section is read once its top passes it. */
export const READING_LINE = 80;

interface Box {
  top: number;
  bottom: number;
}
interface Scroller {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  getBoundingClientRect(): Box;
}

/**
 * The position, in document order, of the section the Explanation tab is reading (components/ExplanationReader.tsx
 * `trackReading`), by the exported reader's rule (lib/reader-navigation.ts `readingPosition`): the last section whose
 * top has passed the reading line, or, with the document scrolled to its end, the last whose top shows, so a short last
 * section is reached. −1 when none has.
 */
export function readingSectionPosition(
  scroller: Scroller,
  sections: readonly { getBoundingClientRect(): Box }[]
): number {
  const box = scroller.getBoundingClientRect();
  return readingPosition(
    sections.length,
    (index) => sections[index].getBoundingClientRect().top,
    box.top + READING_LINE,
    atScrollEnd(scroller) ? box.bottom : undefined
  );
}

/** Sections that lay out in full while one of these is set (src/globals.css), whatever content-visibility says. */
const SIZING = 'data-sizing';
const NEAR = 'data-near';
/**
 * How near the view, in pixels, a section mounts its code (ExplanationReader's PairedSection) and renders ahead. The
 * same distance, so code that mounts is laid out, and its height recorded, while it loads: a section that left with its
 * code still loading would keep the height it had then.
 */
export const NEAR_VIEW = 1200;
/** Sections laid out per frame by the background pass. */
const BATCH = 3;

/**
 * Gives the Explanation's sections their real heights before the reader reaches them. Sections skip rendering while far
 * from the view (content-visibility: auto) and hold a remembered size meanwhile (`contain-intrinsic-block-size: auto`):
 * the stylesheet's estimate until a section has rendered once, then the height it had when it last rendered. So each
 * section renders once in the background, a few per frame, which records its height, and the sections near the view
 * (NEAR_VIEW) render ahead, so code that mounts as it comes near has its height recorded before it shows. Far sections
 * still skip, so a long explanation stays cheap to scroll and resize. Returns the cleanup.
 */
export function sizeSections(scroller: HTMLElement, sections: readonly HTMLElement[]): () => void {
  const near = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) entry.target.toggleAttribute(NEAR, entry.isIntersecting);
    },
    { root: scroller, rootMargin: `${NEAR_VIEW}px 0px` }
  );
  for (const section of sections) near.observe(section);
  // In document order, from the first: one frame lays out a batch and records its sizes, the next lets it go.
  let next = 0;
  let sizing: readonly HTMLElement[] = [];
  let frame = 0;
  // A hidden tab lays nothing out: the pass waits for it to show.
  const shown = new ResizeObserver(() => {
    if (!scroller.clientHeight || frame || next >= sections.length) return;
    shown.disconnect();
    frame = requestAnimationFrame(step);
  });
  const release = () => {
    for (const section of sizing) section.removeAttribute(SIZING);
    sizing = [];
  };
  function step() {
    frame = 0;
    release();
    if (!scroller.isConnected || next >= sections.length) return;
    if (!scroller.clientHeight) {
      shown.observe(scroller);
      return;
    }
    sizing = sections.slice(next, next + BATCH);
    next += BATCH;
    for (const section of sizing) section.setAttribute(SIZING, '');
    frame = requestAnimationFrame(step);
  }
  frame = requestAnimationFrame(step);
  // For the browser checks: every section has been sized, and each near the view renders.
  const unregister = registerSettled('explanation-sections', () => {
    if (!scroller.isConnected || !scroller.clientHeight) return true;
    if (next < sections.length || sizing.length)
      return `sized ${Math.min(next, sections.length) - sizing.length} of ${sections.length} sections`;
    const view = scroller.getBoundingClientRect();
    const late = sections.find((section) => {
      const box = section.getBoundingClientRect();
      const near = box.bottom > view.top - NEAR_VIEW + 1 && box.top < view.bottom + NEAR_VIEW - 1;
      const far = box.bottom < view.top - NEAR_VIEW - 1 || box.top > view.bottom + NEAR_VIEW + 1;
      return section.hasAttribute(NEAR) ? far : near;
    });
    return late ? `section ${late.dataset.explanationSection ?? late.className} has not caught up with the view` : true;
  });
  return () => {
    cancelAnimationFrame(frame);
    shown.disconnect();
    release();
    near.disconnect();
    for (const section of sections) section.removeAttribute(NEAR);
    unregister();
  };
}

/**
 * Keeps what the reader sees in place while sections above it change height: a section that renders for the first time,
 * code that mounts as it comes near (ExplanationReader's PairedSection), a diff that takes its real height. Scroll
 * anchoring should do this, but it does not always, and when it does not, or adjusts by the wrong amount, the content
 * under the reader jumps.
 *
 * So the section at the top of the view is noted on every scroll and height change, with its place in the document
 * (its top plus the scroll position) and the scroll position. A change inside the section does not move its place; one
 * above does, and the scroll has to move as far. As a height change is laid out (ResizeObserver, before the frame
 * paints), the scroll has moved by the browser's anchoring alone since the note, and moves on by what that missed.
 *
 * `paused` says when something else places the page (a section jump, a position restore): this then only notes. A
 * width change is left to the browser and to those, as text rewraps everywhere. Returns the cleanup.
 */
export function keepReadingPlace(
  scroller: HTMLElement,
  sections: readonly HTMLElement[],
  paused: () => boolean
): () => void {
  let anchor: HTMLElement | undefined;
  /** The anchor's top in the document's content, and the scroll position, when noted. */
  let place = 0;
  let scrollTop = 0;
  let width = 0;
  const placeOf = (section: HTMLElement) =>
    section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  const note = () => {
    anchor = undefined;
    if (!scroller.clientHeight) return;
    const top = scroller.getBoundingClientRect().top;
    const position = readingPosition(sections.length, (index) => sections[index].getBoundingClientRect().top, top);
    const section = sections.at(Math.max(0, position));
    if (!section) return;
    anchor = section;
    place = placeOf(section);
    scrollTop = scroller.scrollTop;
    width = scroller.clientWidth;
  };
  /** How far the content above the anchor has grown since the note, or 0 when this is not to keep the place now. */
  const grown = () =>
    anchor?.isConnected && !paused() && scroller.clientHeight && scroller.clientWidth === width
      ? placeOf(anchor) - place
      : 0;
  const resized = new ResizeObserver(() => {
    const change = grown();
    const missed = change - (scroller.scrollTop - scrollTop);
    if (Math.abs(change) >= 1 && Math.abs(missed) >= 1) scroller.scrollTop += missed;
    note();
  });
  for (const section of sections) resized.observe(section);
  scroller.addEventListener('scroll', note, { passive: true });
  note();
  return () => {
    resized.disconnect();
    scroller.removeEventListener('scroll', note);
  };
}
