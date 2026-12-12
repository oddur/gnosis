import { atScrollEnd, readingPosition } from './reader-navigation';
import { scrollerFollowed } from './diff-layout';
import { isResizing } from './resize-activity';
import { noteLayout, registerSettled } from './test-settled';
import { jumpOnItsWay } from './tree-symbol-sync';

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
    // Hidden, the frame laid nothing out: the batch is not sized yet, and goes first when the tab shows.
    if (!scroller.clientHeight) {
      for (const section of sizing) section.removeAttribute(SIZING);
      waiting = [...sizing, ...waiting];
      sizing = [];
      if (scroller.isConnected && waiting.length) shown.observe(scroller);
      return;
    }
    release();
    if (!scroller.isConnected || !waiting.length) return;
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

/**
 * What a landing hold scrolls by after a layout (holdLandings): `change` is how far the content above the held section
 * moved it, `anchored` how far the browser's scroll anchoring scrolled meanwhile. When the reader sees the section's
 * start (`startShows`: its top within the reading line of the view's top, as a jump to it lands), its start is their
 * place, and all that anchoring missed or overshot is made up: anchoring can follow growth inside the section, above
 * the line it anchors to, and move the start away. Inside the section, the browser's anchor is nearer the reader's
 * line, so only what anchoring fell short of is made up, never more than the change. 0 when nothing is to be made up.
 */
export function landingCorrection(change: number, anchored: number, startShows: boolean): number {
  if (Math.abs(change) < 1) return 0;
  const missed = change - anchored;
  if (Math.abs(missed) < 1) return 0;
  if (startShows) return missed;
  if (Math.sign(missed) !== Math.sign(change)) return 0;
  return Math.abs(missed) > Math.abs(change) ? change : missed;
}

/**
 * The position of the section a landing hold keeps in place (holdLandings): the one at the top of the view, the last
 * whose top is at or above the view's top. A top up to 1px below counts as at the top: a jump that lands a section's
 * start at the top leaves it a fraction of a pixel below when the document sits at a fractional offset (a taller,
 * wrapped toolbar above it), and the hold must keep that section, not the one above it, whose own growth would then go
 * uncorrected (#808). 0 when none is.
 */
export function landingAnchorPosition(count: number, top: (position: number) => number, viewTop: number): number {
  return Math.max(0, readingPosition(count, top, viewTop + 1));
}

/** How long a landing is held at most, in ms. */
const LANDING_HOLD = 800;

/**
 * Holds the reader's place right after a jump lands (a scrollbar drag let go, Home or End, find, a script), for up to
 * LANDING_HOLD ms. The sections above the landing then mount their code (ExplanationReader's PairedSection), which
 * grows them past the estimate their size was taken with, and scroll anchoring does not always follow, so the content
 * moved by up to 200px.
 *
 * A jump is a scroll that moves more than the view's height in one step without the pointer down, or a pointer drag
 * that ends more than that from where it began. While held, the section at the top of the view keeps its place: as a
 * height change is laid out (ResizeObserver, before the frame paints), what moved it that the browser's anchoring did
 * not make up for is made up. Nothing is held, and a hold ends, while `blocked()` (a section jump on its way), while
 * something else places the scroller (lib/diff-layout.ts scrollerFollowed, a jump in Changes on its way), while a
 * panel is resized, or when the scroller's width changes. The reader's wheel, key, pointer or touch, or any scroll
 * this did not expect, ends it at once. Returns the cleanup.
 */
export function holdLandings(
  scroller: HTMLElement,
  sections: readonly HTMLElement[],
  blocked: () => boolean
): () => void {
  /** Why a hold may not start or go on, for the timeout dumps' notes; '' when nothing stops it. */
  const busy = () =>
    blocked()
      ? 'blocked'
      : scrollerFollowed(scroller)
        ? 'followed'
        : jumpOnItsWay()
          ? 'jump'
          : isResizing()
            ? 'resizing'
            : document.documentElement.hasAttribute('data-panel-resizing')
              ? 'panel-resizing'
              : '';
  const sectionName = (section: HTMLElement) => section.dataset.explanationSection ?? String(sections.indexOf(section));
  let last = scroller.scrollTop;
  let pressedAt: number | undefined;
  /** The held section, its place in the document's content, the scroll position then, and the width. */
  let hold:
    | {
        anchor: HTMLElement;
        place: number;
        scrollTop: number;
        width: number;
        timer: ReturnType<typeof setTimeout>;
        checked?: boolean;
      }
    | undefined;
  const placeOf = (section: HTMLElement) =>
    section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  const release = (why: string) => {
    if (!hold) return;
    clearTimeout(hold.timer);
    hold = undefined;
    noteLayout({ kind: 'hold-release', where: 'explanation', scrollTop: Math.round(scroller.scrollTop), detail: why });
  };
  const arm = () => {
    release('re-armed');
    const reason = busy() || (scroller.clientHeight ? '' : 'no height');
    if (reason) {
      noteLayout({
        kind: 'hold-skip',
        where: 'explanation',
        scrollTop: Math.round(scroller.scrollTop),
        detail: reason,
      });
      return;
    }
    const top = scroller.getBoundingClientRect().top;
    const anchor =
      sections[landingAnchorPosition(sections.length, (index) => sections[index].getBoundingClientRect().top, top)];
    if (!anchor) return;
    hold = {
      anchor,
      place: placeOf(anchor),
      scrollTop: scroller.scrollTop,
      width: scroller.clientWidth,
      timer: setTimeout(() => release('timer'), LANDING_HOLD),
    };
    noteLayout({
      kind: 'hold-arm',
      where: 'explanation',
      scrollTop: Math.round(scroller.scrollTop),
      detail: `section ${sectionName(anchor)} at ${Math.round(hold.place - hold.scrollTop)}`,
    });
  };
  const resized = new ResizeObserver(() => {
    // Scroll anchoring moves the scroll as it lays out a height change, before this runs and before the scroll event:
    // counted here, that move is not taken for a jump the reader made.
    if (!hold) {
      last = scroller.scrollTop;
      return;
    }
    const reason =
      busy() ||
      (!hold.anchor.isConnected
        ? 'disconnected'
        : !scroller.clientHeight
          ? 'no height'
          : scroller.clientWidth !== hold.width
            ? 'width'
            : '');
    if (reason) {
      release(reason);
      return;
    }
    const change = placeOf(hold.anchor) - hold.place;
    // Where the hold keeps the section's top, against the view's top.
    const offset = hold.place - hold.scrollTop;
    const missed = landingCorrection(change, scroller.scrollTop - hold.scrollTop, offset >= -READING_LINE);
    // For the timeout dumps: the first check, and each that corrects.
    if (missed || !hold.checked)
      noteLayout({
        kind: 'hold-check',
        where: 'explanation',
        scrollTop: Math.round(scroller.scrollTop),
        detail: `change ${Math.round(change)} anchored ${Math.round(scroller.scrollTop - hold.scrollTop)} offset ${Math.round(offset)} missed ${Math.round(missed)}`,
      });
    hold.checked = true;
    if (missed) {
      scroller.scrollTop += missed;
      noteLayout({
        kind: 'keep-place',
        where: 'explanation',
        scrollTop: Math.round(scroller.scrollTop),
        detail: `shift ${Math.round(missed)}`,
      });
    }
    hold.place = placeOf(hold.anchor);
    hold.scrollTop = scroller.scrollTop;
    last = scroller.scrollTop;
  });
  for (const section of sections) resized.observe(section);
  const scrolled = () => {
    const top = scroller.scrollTop;
    const moved = top - last;
    last = top;
    // Held, the scroll stays where the hold left it; anything else moved it, and wins.
    if (hold) {
      if (Math.abs(top - hold.scrollTop) > 1) release(`scrolled ${Math.round(top - hold.scrollTop)}`);
      return;
    }
    if (pressedAt === undefined && Math.abs(moved) > scroller.clientHeight) arm();
  };
  const pressed = () => {
    release('pressed');
    pressedAt = scroller.scrollTop;
  };
  const letGo = () => {
    if (pressedAt === undefined) return;
    const from = pressedAt;
    pressedAt = undefined;
    if (Math.abs(scroller.scrollTop - from) > scroller.clientHeight) arm();
  };
  // A press whose pointerup never comes (a context menu, the window losing focus, a release outside it) ends too.
  const forget = () => {
    pressedAt = undefined;
  };
  const moved = (event: PointerEvent) => {
    if (pressedAt !== undefined && event.buttons === 0) letGo();
  };
  const inputs = ['wheel', 'keydown', 'touchstart'] as const;
  scroller.addEventListener('scroll', scrolled, { passive: true });
  scroller.addEventListener('pointerdown', pressed, { passive: true });
  scroller.addEventListener('lostpointercapture', letGo, { passive: true });
  window.addEventListener('pointerup', letGo, { passive: true });
  window.addEventListener('pointercancel', letGo, { passive: true });
  window.addEventListener('pointermove', moved, { passive: true });
  window.addEventListener('contextmenu', forget, { passive: true });
  window.addEventListener('blur', forget);
  const input = (event: Event) => release(event.type);
  for (const type of inputs) window.addEventListener(type, input, { capture: true, passive: true });
  return () => {
    release('cleanup');
    resized.disconnect();
    scroller.removeEventListener('scroll', scrolled);
    scroller.removeEventListener('pointerdown', pressed);
    window.removeEventListener('pointerup', letGo);
    window.removeEventListener('pointercancel', letGo);
    scroller.removeEventListener('lostpointercapture', letGo);
    window.removeEventListener('pointermove', moved);
    window.removeEventListener('contextmenu', forget);
    window.removeEventListener('blur', forget);
    for (const type of inputs) window.removeEventListener(type, input, { capture: true });
  };
}
