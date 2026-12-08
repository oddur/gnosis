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
export function readingSectionPosition(scroller: Scroller, sections: readonly { getBoundingClientRect(): Box }[]): number {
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
/** Sections laid out per frame by the background pass. */
const BATCH = 3;

/**
 * Gives the Explanation's sections their real heights before the reader reaches them. Sections skip rendering while far
 * from the view (content-visibility: auto) and hold a remembered size meanwhile (`contain-intrinsic-block-size: auto`):
 * the stylesheet's estimate until a section has rendered once, then the height it had when it last rendered. So each
 * section renders once in the background, a few per frame, which records its height, and the sections within a
 * viewport of the view render ahead, so code that mounts as it comes near (ExplanationReader's PairedSection) has its
 * height recorded before it shows. Far sections still skip, so a long explanation stays cheap to scroll and resize.
 * Returns the cleanup.
 */
export function sizeSections(scroller: HTMLElement, sections: readonly HTMLElement[]): () => void {
  const near = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) entry.target.toggleAttribute(NEAR, entry.isIntersecting);
    },
    { root: scroller, rootMargin: '100% 0px' }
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
  const unregister = registerSettled('explanation-sections', () =>
    !scroller.isConnected || !scroller.clientHeight || (next >= sections.length && !sizing.length)
      ? true
      : `sized ${Math.min(next, sections.length) - sizing.length} of ${sections.length} sections`
  );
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
 * anchoring should do this, but it does not always, and the content under the reader then jumps. So the section at the
 * top of the view, and where it was, are noted on every scroll; when a section above it changes height and it has moved,
 * the scroll moves with it before the frame paints (ResizeObserver runs after layout, before paint).
 *
 * `paused` says when something else places the page (a section jump, a position restore): this then only notes. A
 * width change is left to the browser and to those, as text rewraps everywhere. Returns the cleanup.
 */
export function keepReadingPlace(scroller: HTMLElement, sections: readonly HTMLElement[], paused: () => boolean): () => void {
  let anchor: HTMLElement | undefined;
  let anchorTop = 0;
  let width = 0;
  const note = () => {
    anchor = undefined;
    if (!scroller.clientHeight) return;
    const top = scroller.getBoundingClientRect().top;
    const position = readingPosition(sections.length, (index) => sections[index].getBoundingClientRect().top, top);
    const section = sections.at(Math.max(0, position));
    if (!section) return;
    anchor = section;
    anchorTop = section.getBoundingClientRect().top - top;
    width = scroller.clientWidth;
  };
  const resized = new ResizeObserver((entries) => {
    const reading = anchor;
    // A change in the reader's own section, or below it, is the browser's to anchor: it keeps the line in view, which
    // this, holding the section's top, would undo.
    const above =
      !!reading &&
      entries.some(
        (entry) => entry.target !== reading && !!(entry.target.compareDocumentPosition(reading) & Node.DOCUMENT_POSITION_FOLLOWING)
      );
    if (!reading?.isConnected || !above || paused() || !scroller.clientHeight || scroller.clientWidth !== width) {
      note();
      return;
    }
    const moved = reading.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchorTop;
    // Setting scrollTop fires a scroll event, which notes the place again.
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
  });
  for (const section of sections) resized.observe(section);
  scroller.addEventListener('scroll', note, { passive: true });
  note();
  return () => {
    resized.disconnect();
    scroller.removeEventListener('scroll', note);
  };
}
