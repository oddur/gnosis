import { registerSettled } from './test-settled';

/**
 * The 'diff-heights' settled key, for the browser checks: the diffs near the view have taken their real heights.
 *
 * Parts of a diff scroller take their height late. content-visibility: auto skips a file group, an Explanation section
 * or a slice of a large diff away from the view, at a placeholder height, and draws it at its real height at the next
 * rendering update once it comes near. A slice of a large diff keeps its estimate until the diff inside has drawn
 * (components/ChangesDiff.tsx), and a diff host is empty until Pierre fills it. Each change moves what is below it, and
 * the app reacts to it in ResizeObserver callbacks (row measurements, pinned headers, held scroll positions).
 *
 * The key is unsettled while, in a visible diff scroller, within a viewport above or below its view:
 * - a part has a ResizeObserver delivery still to come: its height now is not the height last delivered for it, or it
 *   was never delivered (the check starts observing a part the first time it sees it);
 * - a slice of a large diff, or a diff host, has not drawn yet;
 * - a part on screen still has its contents skipped by content-visibility, so it shows its placeholder height.
 * Parts inside skipped or hidden content have no layout to wait for.
 */
export const DIFF_HEIGHTS_KEY = 'diff-heights';

/** The scrollers diffs are read in (DIFF_SCROLLER in components/ChangesDiff.tsx). */
const SCROLLERS = '.commit-diff-stream, [data-diff-scroller]';
/** What takes its height late: content-visibility parts, virtualized stream rows, slices and diff hosts. */
const PARTS = [
  '.commit-stream-row',
  '.review-file-group',
  '.explanation-introduction',
  '.explanation-section',
  '.explanation-ending',
  '.changes-slice',
  'diffs-container',
].join(', ');

/** One part as the check sees it. Coordinates are viewport pixels. */
export interface HeightPart {
  /** Names the part in the reason. */
  name: string;
  top: number;
  bottom: number;
  /** Rendered: not hidden, and not inside content that content-visibility skips. */
  rendered: boolean;
  /** Its own contents are skipped by content-visibility: it shows its placeholder height. */
  skipped: boolean;
  /** A slice or diff host that has not drawn its diff yet. */
  drawing: boolean;
  /** Its height now, and the height a ResizeObserver last delivered for it (undefined: none delivered yet). */
  height: number;
  delivered: number | undefined;
}

/** Why the parts near `view` have not taken their real heights, or undefined when they have. */
export function heightsUnsettled(view: { top: number; bottom: number }, parts: Iterable<HeightPart>): string | undefined {
  const margin = view.bottom - view.top;
  for (const part of parts) {
    if (!part.rendered || part.bottom <= view.top - margin || part.top >= view.bottom + margin) continue;
    if (part.delivered === undefined) return `${part.name} has not had its first resize delivered yet`;
    if (Math.abs(part.height - part.delivered) >= 0.5)
      return `${part.name} is ${Math.round(part.height)}px tall, and the resize from ${Math.round(part.delivered)}px is not delivered yet`;
    if (part.drawing) return `${part.name} has not drawn its diff yet`;
    if (part.skipped && part.bottom > view.top && part.top < view.bottom)
      return `${part.name} is on screen with its contents still skipped (its placeholder height)`;
  }
  return undefined;
}

function partName(element: Element) {
  const data = element instanceof HTMLElement ? element.dataset : {};
  const where = data.filePath ?? data.file ?? data.slice ?? data.explanationSection;
  return `${element.tagName.toLowerCase()}${element.classList.length ? '.' + [...element.classList].slice(0, 2).join('.') : ''}${where !== undefined ? ` (${where})` : ''}`;
}

/** Its contents are rendered by the box but skipped by content-visibility. */
function contentsSkipped(element: Element) {
  for (const child of element.children)
    if (child.checkVisibility() && !child.checkVisibility({ contentVisibilityAuto: true })) return true;
  return false;
}

function drawing(element: Element) {
  if (element.matches('.changes-slice')) return !element.hasAttribute('data-drawn') && !contentsSkipped(element);
  if (element.localName === 'diffs-container') return !element.shadowRoot?.querySelector('[data-line]');
  return false;
}

// The heights ResizeObserver last delivered, for the parts the check has seen. Only the checks use it.
let observer: ResizeObserver | undefined;
const observed = new Set<Element>();
const delivered = new WeakMap<Element, number>();

function deliveredHeight(element: Element) {
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) delivered.set(entry.target, entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height);
  });
  if (!observed.has(element)) {
    observed.add(element);
    observer.observe(element, { box: 'border-box' });
  }
  return delivered.get(element);
}

/** Why the diffs on screen have not taken their real heights, or true. */
export function diffHeightsSettled(): true | string {
  for (const element of observed)
    if (!element.isConnected) {
      observer?.unobserve(element);
      observed.delete(element);
    }
  for (const scroller of document.querySelectorAll<HTMLElement>(SCROLLERS)) {
    if (!scroller.isConnected || !scroller.clientHeight || !scroller.checkVisibility()) continue;
    // What the reader sees: the scroller's box inside the window.
    const box = scroller.getBoundingClientRect();
    const view = { top: Math.max(box.top, 0), bottom: Math.min(box.bottom, window.innerHeight) };
    if (view.bottom <= view.top) continue;
    // Every part is read, so the first check observes them all at once.
    const parts: HeightPart[] = [];
    for (const element of scroller.querySelectorAll(PARTS)) {
      // A nested scroller's parts are read against their own view.
      if (element.parentElement?.closest(SCROLLERS) !== scroller) continue;
      const rendered = element.checkVisibility({ contentVisibilityAuto: true });
      const rect = element.getBoundingClientRect();
      parts.push({
        name: partName(element),
        top: rect.top,
        bottom: rect.bottom,
        rendered,
        skipped: rendered && contentsSkipped(element),
        drawing: rendered && drawing(element),
        height: rect.height,
        delivered: rendered ? deliveredHeight(element) : undefined,
      });
    }
    const reason = heightsUnsettled(view, parts);
    if (reason) return `${partName(scroller)}: ${reason}`;
  }
  return true;
}

let users = 0;
let unregister: (() => void) | undefined;
/** Registers 'diff-heights' while any diff is mounted. Returns the function that releases it. */
export function registerDiffHeights(): () => void {
  if (typeof window === 'undefined' || !window.__gnosisSettled) return () => {};
  if (users++ === 0) unregister = registerSettled(DIFF_HEIGHTS_KEY, diffHeightsSettled);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--users > 0) return;
    unregister?.();
    unregister = undefined;
    observer?.disconnect();
    observer = undefined;
    observed.clear();
  };
}
