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
 * - a part shows its placeholder height, its contents skipped by content-visibility, while the browser has said it
 *   draws them (its last contentvisibilityautostatechange said not skipped), or has not said yet.
 * Parts inside skipped or hidden content, and parts with no box (0×0), have no layout to wait for. Whether a skipped part
 * is to be drawn is the browser's call, not a rect test: its relevance takes in the clips of the scrollers around the
 * part and subpixel edges, and a part the browser leaves skipped keeps its placeholder for as long as it stays there.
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
  /**
   * What the browser last said of its contents (contentvisibilityautostatechange): true skipped, false drawn, undefined
   * nothing yet.
   */
  reported?: boolean;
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
  return part.skipped ? placeholderUnsettled(part.name, part.reported) : undefined;
}

/**
 * Why a part whose contents content-visibility skips (it shows its placeholder height) still waits, from what the
 * browser last said of it: drawing them, so its real height is a rendering away; or nothing yet, as for a part the
 * browser has not reached. A part the browser says it skips is done: it is not drawn, near the view or not.
 */
export function placeholderUnsettled(name: string, reported: boolean | undefined): string | undefined {
  if (reported === true) return undefined;
  return reported === false
    ? `${name} shows its placeholder height, and the browser has said it draws its contents`
    : `${name} shows its placeholder height, and the browser has not said whether it draws its contents`;
}

const span = (rect: { top: number; bottom: number }) => `${Math.round(rect.top)}..${Math.round(rect.bottom)}`;

/**
 * For a reason: the part's place against the view, which of its children content-visibility skips, and the ancestors
 * up to the scroller that clip it, stick, or skip their contents, with their places. Content-visibility decides what is
 * on screen from what those clip, not from the scroller's box alone.
 */
function describePart(element: Element, scroller: Element, view: { top: number; bottom: number }) {
  const out = [`at ${span(element.getBoundingClientRect())} in view ${span(view)}`, `content-visibility ${getComputedStyle(element).contentVisibility}`];
  const reported = reportedSkipped.get(element);
  if (reported !== undefined) out.push(`the browser last said its contents are ${reported ? 'skipped' : 'drawn'}`);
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

/** A part or row as `layoutPendingAbove` reads it: viewport pixels. */
export interface PendingPart {
  top: number;
  bottom: number;
  /** Not drawn yet (a slice, or a diff host Pierre has not filled): it shows a placeholder height. */
  drawing: boolean;
  /** Its Changes stream row, if it is in one. */
  row?: { top: number; bottom: number };
}
export interface PendingRow {
  index: number;
  top: number;
  bottom: number;
}

/**
 * Whether the layout above viewport `y`, from the view's `top` down, is still to change, so what is at `y` will move:
 * - a diff part not drawn yet in the view above `y`, or above the view in a row that crosses the top edge: when it
 *   draws, the virtualizer makes up for its growth only in rows wholly above the view;
 * - a Changes row whose height the stream has not placed the next row for yet: rows are absolutely placed one after
 *   another, and the virtualizer places the next one only once the resize is delivered and React has rendered, which
 *   can be frames after the diff drew. A row and the next one apart or overlapping wait to be placed again.
 */
export function layoutPendingAbove(top: number, y: number, parts: Iterable<PendingPart>, rows: PendingRow[]): boolean {
  const above = (box: { top: number; bottom: number }) => box.bottom > top && box.top < y;
  for (const part of parts) if (part.drawing && part.top < y && (above(part) || (!!part.row && above(part.row)))) return true;
  const sorted = [...rows].sort((a, b) => a.index - b.index);
  for (let i = 0; i + 1 < sorted.length; i++)
    if (sorted[i + 1].index === sorted[i].index + 1 && above(sorted[i]) && Math.abs(sorted[i].bottom - sorted[i + 1].top) >= 1) return true;
  return false;
}

/**
 * `layoutPendingAbove` for `scroller`, read from its parts as the diff-heights check reads them (PARTS: rendered, with a
 * box, not in a nested scroller). PrFileInspection's line jump holds while this is true, for STREAM_HOLD_MS at most.
 */
export function diffLayoutPendingAbove(scroller: Element, y: number): boolean {
  const parts: PendingPart[] = [];
  const rows: PendingRow[] = [];
  for (const element of scroller.querySelectorAll<HTMLElement>(PARTS)) {
    if (element.parentElement?.closest(SCROLLERS) !== scroller) continue;
    const rect = element.getBoundingClientRect();
    if ((rect.width === 0 && rect.height === 0) || !element.checkVisibility({ contentVisibilityAuto: true })) continue;
    if (element.matches('.commit-stream-row')) {
      if (element.dataset.index !== undefined && !element.hidden) rows.push({ index: Number(element.dataset.index), top: rect.top, bottom: rect.bottom });
      continue;
    }
    if (!drawing(element)) continue;
    const row = element.closest('.commit-stream-row')?.getBoundingClientRect();
    parts.push({ top: rect.top, bottom: rect.bottom, drawing: true, row: row && { top: row.top, bottom: row.bottom } });
  }
  return layoutPendingAbove(scroller.getBoundingClientRect().top, y, parts, rows);
}

/**
 * What the browser last said of each content-visibility: auto part: whether its contents are skipped. A listener on
 * each registered scroller hears it (the event does not bubble, so the listener captures it).
 */
const reportedSkipped = new WeakMap<Element, boolean>();
const STATE_EVENT = 'contentvisibilityautostatechange';
function heardState(event: Event) {
  if (event.target instanceof Element) reportedSkipped.set(event.target, (event as Event & { skipped: boolean }).skipped);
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
        reported: reportedSkipped.get(element),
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
  const count = scrollers.get(scroller) ?? 0;
  // Registered as it mounts, before its parts' first rendering: it hears every part's first state.
  if (!count) scroller.addEventListener(STATE_EVENT, heardState, { capture: true });
  scrollers.set(scroller, count + 1);
  unregister ??= registerSettled(DIFF_HEIGHTS_KEY, diffHeightsSettled);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (scrollers.get(scroller) ?? 1) - 1;
    if (count > 0) scrollers.set(scroller, count);
    else {
      scrollers.delete(scroller);
      scroller.removeEventListener(STATE_EVENT, heardState, { capture: true });
    }
    if (scrollers.size) return;
    unregister?.();
    unregister = undefined;
    observer?.disconnect();
    observer = undefined;
    observed.clear();
    delivered = new WeakMap();
  };
}
