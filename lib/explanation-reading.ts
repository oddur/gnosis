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
 * still skip, so a long explanation stays cheap to scroll and resize.
 *
 * `sized` holds the sections already sized, so a new run (a tab shown again, a new review) sizes only the new ones. A
 * run leaves the render-ahead marks in place: the next run's observer corrects them in its first delivery, and
 * clearing them in between would skip, for a frame, sections the reader is looking at. Returns the cleanup.
 */
export function sizeSections(
  scroller: HTMLElement,
  sections: readonly HTMLElement[],
  sized: WeakSet<Element>
): () => void {
  const near = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) entry.target.toggleAttribute(NEAR, entry.isIntersecting);
    },
    { root: scroller, rootMargin: `${NEAR_VIEW}px 0px` }
  );
  for (const section of sections) near.observe(section);
  // In document order: one frame lays out a batch and records its sizes, the next lets it go.
  let waiting = sections.filter((section) => !sized.has(section));
  let sizing: readonly HTMLElement[] = [];
  let frame = 0;
  // A hidden tab lays nothing out: the pass waits for it to show.
  const shown = new ResizeObserver(() => {
    if (!scroller.clientHeight || frame || !waiting.length) return;
    shown.disconnect();
    frame = requestAnimationFrame(step);
  });
  const release = () => {
    for (const section of sizing) {
      section.removeAttribute(SIZING);
      sized.add(section);
    }
    sizing = [];
  };
  function step() {
    frame = 0;
    release();
    if (!scroller.isConnected || !waiting.length) return;
    if (!scroller.clientHeight) {
      shown.observe(scroller);
      return;
    }
    sizing = waiting.slice(0, BATCH);
    waiting = waiting.slice(BATCH);
    for (const section of sizing) section.setAttribute(SIZING, '');
    frame = requestAnimationFrame(step);
  }
  frame = requestAnimationFrame(step);
  // For the browser checks: every section has been sized, and each near the view renders.
  const unregister = registerSettled('explanation-sections', () => {
    if (!scroller.isConnected || !scroller.clientHeight) return true;
    if (waiting.length || sizing.length)
      return `${waiting.length + sizing.length} of ${sections.length} sections to size`;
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
    // A batch cut short was laid out in its frame only if that frame ran; size it again next time.
    for (const section of sizing) section.removeAttribute(SIZING);
    sizing = [];
    near.disconnect();
    unregister();
  };
}
