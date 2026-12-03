import { registerSettled } from './test-settled';

/**
 * The 'diff-heights' settled key, for the browser checks: the diffs near the view have taken their real heights.
 *
 * Parts of a diff scroller take their height late. content-visibility: auto skips a file group, an Explanation section
 * or a slice of a large diff away from the view, at a placeholder height, and draws it at its real height at the next
 * rendering update once it comes near. A slice of a large diff keeps its estimate until the diff inside has drawn
 * (components/ChangesDiff.tsx), and a hunk's diff host is empty until Pierre fills it. Each change moves what is below
 * it, and the app reacts to it in ResizeObserver callbacks (row measurements, pinned headers, held scroll positions).
 *
 * It covers the Changes stream and the Explanation document only: they register their scrollers. Other diff scrollers
 * (Conflicts, Conversation, step cards) do not. For each registered scroller that is visible, the key is unsettled
 * while, within a viewport above or below its view:
 * - a part has a ResizeObserver delivery still to come: its height now is not the height last delivered for it, or it
 *   was never delivered (the check starts observing a part when it first sees it near the view);
 * - a slice of a large diff, or a hunk's diff host, has not drawn yet;
 * - a part on screen still has its contents skipped by content-visibility, so it shows its placeholder height.
 * Parts inside skipped or hidden content, and parts with no box (0×0), have no layout to wait for.
 */
export const DIFF_HEIGHTS_KEY = 'diff-heights';

/** Diff scrollers (DIFF_SCROLLER in components/ChangesDiff.tsx). Parts inside one nested in a registered scroller are not that view's. */
const SCROLLERS = '.commit-diff-stream, [data-diff-scroller]';
/** What takes its height late: content-visibility parts, virtualized stream rows, slices and hunks' diff hosts. */
const PARTS = [
  '.commit-stream-row',
  '.review-file-group',
  '.explanation-introduction',
  '.explanation-section',
  '.explanation-ending',
  '.changes-slice',
  '.changes-slice > diffs-container',
  '.diff-hunk > diffs-container',
].join(', ');

/** One part as the check sees it. Coordinates are viewport pixels. */
export interface HeightPart {
  /** Names the part in the reason. */
  name: string;
  top: number;
  bottom: number;
  width: number;
  /** Rendered: not hidden, and not inside content that content-visibility skips. */
  rendered: boolean;
  /** Its own contents are skipped by content-visibility: it shows its placeholder height. */
  skipped: boolean;
  /** A slice or hunk host that has not drawn its diff yet. */
  drawing: boolean;
  /** Its height now, and the height a ResizeObserver last delivered for it (undefined: none delivered yet). */
  height: number;
  delivered: number | undefined;
  /** Where it is and what clips it, for the reason. Read only for the part the reason names. */
  detail?: () => string;
}

/** Whether `part` is within a viewport above or below `view`: the parts the key waits for. */
export function nearView(view: { top: number; bottom: number }, part: { top: number; bottom: number }) {
  const margin = view.bottom - view.top;
  return part.bottom > view.top - margin && part.top < view.bottom + margin;
}

/** Why the parts near `view` have not taken their real heights, or undefined when they have. */
export function heightsUnsettled(view: { top: number; bottom: number }, parts: Iterable<HeightPart>): string | undefined {
  let first: string | undefined;
  let more = 0;
  for (const part of parts) {
    const reason = partUnsettled(view, part);
    if (!reason) continue;
    if (first === undefined) first = part.detail ? `${reason} [${part.detail()}]` : reason;
    else more++;
  }
  return first === undefined || !more ? first : `${first} (and ${more} more part${more === 1 ? '' : 's'} not settled)`;
}

function partUnsettled(view: { top: number; bottom: number }, part: HeightPart): string | undefined {
  // No box: nothing to lay out, and ResizeObserver says nothing about it.
  if (!part.rendered || (part.width === 0 && part.height === 0) || !nearView(view, part)) return undefined;
  if (part.delivered === undefined) return `${part.name} has not had its first resize delivered yet`;
  if (Math.abs(part.height - part.delivered) >= 0.5)
    return `${part.name} is ${Math.round(part.height)}px tall, and the resize from ${Math.round(part.delivered)}px is not delivered yet`;
  if (part.drawing) return `${part.name} has not drawn its diff yet`;
  if (part.skipped && part.bottom > view.top && part.top < view.bottom)
    return `${part.name} is on screen with its contents still skipped (its placeholder height)`;
  return undefined;
}

const span = (rect: { top: number; bottom: number }) => `${Math.round(rect.top)}..${Math.round(rect.bottom)}`;

/**
 * For a reason: the part's place against the view, which of its children content-visibility skips, and the ancestors
 * up to the scroller that clip it, stick, or skip their contents, with their places. Content-visibility decides what is
 * on screen from what those clip, not from the scroller's box alone.
 */
function describePart(element: Element, scroller: Element, view: { top: number; bottom: number }) {
  const out = [`at ${span(element.getBoundingClientRect())} in view ${span(view)}`, `content-visibility ${getComputedStyle(element).contentVisibility}`];
  const skipped = [...element.children].filter((child) => child.checkVisibility() && !child.checkVisibility({ contentVisibilityAuto: true }));
  if (skipped.length) out.push(`skipped children ${skipped.slice(0, 3).map(partName).join(', ')}${skipped.length > 3 ? ` and ${skipped.length - 3} more` : ''}`);
  const ancestors: string[] = [];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    const marks = [
      style.overflowX !== 'visible' || style.overflowY !== 'visible' ? `overflow ${style.overflowX}/${style.overflowY}` : '',
      /paint|strict|content/.test(style.contain) ? `contain ${style.contain}` : '',
      style.contentVisibility !== 'visible' ? `content-visibility ${style.contentVisibility}` : '',
      style.position === 'sticky' || style.position === 'fixed' ? style.position : '',
    ].filter(Boolean);
    if (marks.length) ancestors.push(`${partName(parent)} ${span(parent.getBoundingClientRect())} ${marks.join(' ')}`);
    if (parent === scroller) break;
  }
  if (ancestors.length) out.push(`ancestors: ${ancestors.join('; ')}`);
  return out.join(', ');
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

/**
 * A slice not drawn yet, or a hunk's diff host Pierre has not filled: no lines. Pierre gives every hunk, and even an
 * empty file, at least one line. Rows, file groups and sections are never drawing themselves. (A host with no box at
 * all is skipped before this.)
 */
function drawing(element: Element) {
  if (element.matches('.changes-slice')) return !element.hasAttribute('data-drawn') && !contentsSkipped(element);
  if (element.localName === 'diffs-container') return !element.shadowRoot?.querySelector('[data-line]');
  return false;
}

// The heights ResizeObserver last delivered, for the parts near a view. Only the checks use it.
let observer: ResizeObserver | undefined;
const observed = new Set<Element>();
let delivered = new WeakMap<Element, number>();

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

/** The scrollers registered, with how many registrations each has. */
const scrollers = new Map<HTMLElement, number>();

/** Why the diffs on screen have not taken their real heights, or true. */
export function diffHeightsSettled(): true | string {
  const near = new Set<Element>();
  let reason: string | undefined;
  for (const scroller of scrollers.keys()) {
    if (!scroller.isConnected || !scroller.clientHeight || !scroller.checkVisibility()) continue;
    // What the reader sees: the scroller's box inside the window.
    const box = scroller.getBoundingClientRect();
    const view = { top: Math.max(box.top, 0), bottom: Math.min(box.bottom, window.innerHeight) };
    if (view.bottom <= view.top) continue;
    // Every part near the view is read, so the first check observes them all at once.
    const parts: HeightPart[] = [];
    for (const element of scroller.querySelectorAll(PARTS)) {
      // A nested scroller's parts are not this view's.
      if (element.parentElement?.closest(SCROLLERS) !== scroller) continue;
      const rect = element.getBoundingClientRect();
      if (!nearView(view, rect) || (rect.width === 0 && rect.height === 0)) continue;
      const rendered = element.checkVisibility({ contentVisibilityAuto: true });
      if (!rendered) continue;
      near.add(element);
      parts.push({
        name: partName(element),
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        rendered,
        skipped: contentsSkipped(element),
        drawing: drawing(element),
        height: rect.height,
        delivered: deliveredHeight(element),
        detail: () => describePart(element, scroller, view),
      });
    }
    const unsettled = heightsUnsettled(view, parts);
    if (unsettled && !reason) reason = `${partName(scroller)} (scrollTop ${Math.round(scroller.scrollTop)} of ${scroller.scrollHeight}): ${unsettled}`;
  }
  // Parts that left the views are observed again, from their first delivery, when they come back.
  for (const element of observed)
    if (!near.has(element)) {
      observer?.unobserve(element);
      observed.delete(element);
      delivered.delete(element);
    }
  return reason ?? true;
}

let unregister: (() => void) | undefined;
/**
 * Registers 'diff-heights' for `scroller` (the Changes stream, the Explanation document) while it is mounted. Returns
 * the function that releases it.
 */
export function registerDiffHeights(scroller: HTMLElement | null | undefined): () => void {
  if (!scroller || typeof window === 'undefined' || !window.__gnosisSettled) return () => {};
  scrollers.set(scroller, (scrollers.get(scroller) ?? 0) + 1);
  unregister ??= registerSettled(DIFF_HEIGHTS_KEY, diffHeightsSettled);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (scrollers.get(scroller) ?? 1) - 1;
    if (count > 0) scrollers.set(scroller, count);
    else scrollers.delete(scroller);
    if (scrollers.size) return;
    unregister?.();
    unregister = undefined;
    observer?.disconnect();
    observer = undefined;
    observed.clear();
    delivered = new WeakMap();
  };
}
