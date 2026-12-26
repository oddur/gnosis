import type { Preferences } from './types';
import type { ShortcutMap } from './use-keyboard-shortcuts';
import { jumpOnItsWay, latestJump } from './tree-symbol-sync';
import { noteLayout } from './test-settled';

export type DiffLayout = Preferences['diffLayout'];

/** What keeps each scroller's position now: each entry says whether it still does. */
const followers = new WeakMap<Element, Set<() => boolean>>();

/**
 * Notes that something places `scroller` while `active()` says so (a kept line, a jump, a held target, a restore).
 * Those that have stopped are forgotten here too, so a scroller nobody asks about keeps only the live ones, not every
 * stopped follower and the diff it held.
 */
export function noteFollower(scroller: Element, active: () => boolean) {
  let set = followers.get(scroller);
  if (!set) followers.set(scroller, (set = new Set()));
  for (const entry of [...set]) if (!entry()) set.delete(entry);
  set.add(active);
}

/** Whether something noted with noteFollower places `scroller` now. One that has stopped is forgotten. */
export function scrollerFollowed(scroller: Element): boolean {
  const set = followers.get(scroller);
  if (!set) return false;
  for (const active of [...set]) {
    if (active()) return true;
    set.delete(active);
  }
  return false;
}

/** `d` switches between split and unified diffs. `u` and `s` choose one directly. */
export const DIFF_LAYOUT_KEYS = { toggle: 'd', unified: 'u', split: 's' } as const;

/** The layout a diff-layout key asks for, or undefined for any other key. */
export function nextDiffLayout(key: string, current: DiffLayout): DiffLayout | undefined {
  if (key === DIFF_LAYOUT_KEYS.toggle) return current === 'split' ? 'unified' : 'split';
  if (key === DIFF_LAYOUT_KEYS.unified) return 'unified';
  if (key === DIFF_LAYOUT_KEYS.split) return 'split';
  return undefined;
}

/** The diff view on screen: its layout, and how to change it through the view's own save path. */
export interface DiffLayoutView {
  layout: DiffLayout;
  choose: (layout: DiffLayout) => void;
}

/** Shortcuts for `d`, `u` and `s`. They do nothing, and leave the key alone, while a modal is open, while the key
 * repeats, or when no diff is on screen. Typing and dialogs are handled by useKeyboardShortcuts. */
export function diffLayoutShortcutMap(view: () => DiffLayoutView | undefined, modalOpen: () => boolean): ShortcutMap {
  const press = (event: KeyboardEvent) => {
    if (event.repeat || modalOpen()) return false;
    const target = view();
    const layout = target && nextDiffLayout(event.key, target.layout);
    if (!target || !layout) return false;
    target.choose(layout);
  };
  return { [DIFF_LAYOUT_KEYS.toggle]: press, [DIFF_LAYOUT_KEYS.unified]: press, [DIFF_LAYOUT_KEYS.split]: press };
}

/** Pierre marks each rendered line with `data-line-index="<unified>,<split>"`. Both layouts keep the unified
 * index, so it identifies the same line before and after a switch. Plain file views use a single number. */
export function unifiedLineIndex(value: string | null | undefined): number | undefined {
  const first = value?.split(',')[0];
  if (!first) return undefined;
  const index = Number(first);
  return Number.isInteger(index) && index >= 0 ? index : undefined;
}

/** What the reader sees at the top of a scroller, inside one file's diff. */
export interface DiffLineAnchor {
  /** Which Pierre diff host in the block holds the line. Long ranges render as several hosts. */
  host: number;
  line?: number;
  /** Pixels from the scroller's top to the line's top. */
  delta: number;
  /** Fallback when the line is not rendered: how far down the block the scroller's top was. */
  fraction: number;
}

function lineSelector(line: number) {
  return `[data-line-index="${line}"],[data-line-index^="${line},"]`;
}

/** Record the diff line at `top`, a viewport y coordinate, inside `block`. */
export function captureDiffLineAnchor(block: HTMLElement, top: number): DiffLineAnchor {
  const bounds = block.getBoundingClientRect();
  const fraction = bounds.height > 0 ? Math.max(0, Math.min(1, (top - bounds.top) / bounds.height)) : 0;
  const hosts = block.querySelectorAll<HTMLElement>('diffs-container');
  for (let host = 0; host < hosts.length; host++) {
    if (hosts[host].getBoundingClientRect().bottom <= top) continue;
    // Split diffs list the left column before the right one, so lines are not in visual order.
    let best: { line: number; top: number } | undefined;
    for (const element of hosts[host].shadowRoot?.querySelectorAll<HTMLElement>('[data-line-index]') ?? []) {
      const rect = element.getBoundingClientRect();
      if (rect.height === 0 || rect.bottom <= top || (best && rect.top >= best.top)) continue;
      const line = unifiedLineIndex(element.dataset.lineIndex);
      if (line !== undefined) best = { line, top: rect.top };
    }
    if (best) return { host, line: best.line, delta: best.top - top, fraction };
    break;
  }
  return { host: -1, delta: 0, fraction };
}

/** The scrollTop that puts the anchored line back at the same height, or undefined while `block` is not laid out. */
export function diffLineAnchorTop(scroller: HTMLElement, block: HTMLElement, anchor: DiffLineAnchor) {
  const top = scroller.getBoundingClientRect().top;
  if (anchor.line !== undefined) {
    const host = block.querySelectorAll<HTMLElement>('diffs-container')[anchor.host] as HTMLElement | undefined;
    const rect = host?.shadowRoot?.querySelector<HTMLElement>(lineSelector(anchor.line))?.getBoundingClientRect();
    if (rect && rect.height > 0) return scroller.scrollTop + rect.top - top - anchor.delta;
  }
  const bounds = block.getBoundingClientRect();
  if (bounds.height === 0) return undefined;
  return scroller.scrollTop + bounds.top - top + anchor.fraction * bounds.height;
}

/**
 * How far to scroll so the reader's line keeps its place after the row it is in changed size: how far the line moved
 * inside its row (`before` and `after` are its offsets from the row's top). Something that grew above the line inside
 * the row, such as a slice drawing at its real height or a hunk's diff filling in, moves it; growth below it does not.
 * Nothing while the reader scrolls, or while something else keeps the position (a jump's hold, a layout switch's
 * follow), or for a move under a pixel.
 */
export function readerLineCorrection(before: number | undefined, after: number | undefined, held: boolean): number {
  if (held || before === undefined || after === undefined) return 0;
  const shift = after - before;
  return Math.abs(shift) >= 1 ? shift : 0;
}

/**
 * The diff host the line `anchor` names in `row`, as an element: kept by the caller, it still names the same host when
 * a slice mounts above it and the hosts' order changes. Undefined when the anchor names no line.
 */
export function diffLineHost(row: HTMLElement, anchor: DiffLineAnchor): HTMLElement | undefined {
  if (anchor.line === undefined) return undefined;
  return row.querySelectorAll<HTMLElement>('diffs-container')[anchor.host];
}

/**
 * The top of line `line` in diff host `host`, from the top of `row`, or undefined while it is not rendered there, or
 * the host has left the row.
 */
export function diffLineOffsetInRow(row: HTMLElement, host: Element | undefined, line: number | undefined) {
  if (line === undefined || !host?.isConnected || !row.contains(host)) return undefined;
  const rect = host.shadowRoot?.querySelector<HTMLElement>(lineSelector(line))?.getBoundingClientRect();
  if (!rect?.height) return undefined;
  return rect.top - row.getBoundingClientRect().top;
}

/**
 * Whether a slice of a large diff near the view (within a viewport above or below it) still waits to mount or to draw:
 * it shows its estimated height until then, and takes its real height when it draws (components/ChangesDiff.tsx). A
 * slice that is not rendered (a collapsed file, a hidden tab) has no layout to wait for.
 */
export function diffsDrawingNear(scroller: HTMLElement) {
  const view = scroller.getBoundingClientRect();
  for (const slice of scroller.querySelectorAll('.changes-slice:not([data-drawn])')) {
    if (!slice.getClientRects().length || !slice.checkVisibility()) continue;
    const rect = slice.getBoundingClientRect();
    if (rect.bottom > view.top - view.height && rect.top < view.bottom + view.height) return true;
  }
  return false;
}

/**
 * Whether a file row's diff has a part still to draw: a slice not drawn yet (or skipped by content-visibility), or a
 * diff host Pierre has not filled. It shows a placeholder height until then (lib/diff-heights.ts).
 */
export function rowStillDrawing(row: Element) {
  if (row.querySelector('.changes-slice:not([data-drawn])')) return true;
  for (const host of row.querySelectorAll('diffs-container')) if (!host.shadowRoot?.querySelector('[data-line]')) return true;
  return false;
}

/**
 * Whether the Changes stream scrolls by as much as a file row changed size, so what the reader sees stays put (the
 * virtualizer's `shouldAdjustScrollPositionOnItemSizeChange`). `top` is the stream's scroll offset; a row's `start` and
 * `end` are where it was before the change.
 *
 * A row in or below the view: no, what changed is below the top. A row's first size corrects its estimate, and a row
 * wholly above the view moves everything in it: yes, as the virtualizer itself does (not while scrolling back up). A row
 * across the top edge is the virtualizer's blind spot: it assumes the row grew below the top. When the reader sees a
 * line of its diff there, the stream's reader-line correction keeps that line in place. When they see none and its diff
 * is still drawing (`drawingAtTop`, noted when the stream last scrolled), the diff fills in under what shows of the row
 * and pushes everything after it down: a jump that fell short at the stream's end, with the previous file's placeholder
 * at the top, lost its line 1,800px below the view that way.
 */
export function keepsPlaceOnRowResize(
  row: { start: number; end: number; measured: boolean },
  { top, backward, drawingAtTop }: { top: number; backward: boolean; drawingAtTop: boolean }
): boolean {
  if (row.start >= top) return false;
  if (!row.measured) return true;
  if (row.end <= top) return !backward;
  return drawingAtTop;
}

/** Keep `scroller` at the position `resolve` returns while diffs re-render and virtualized rows re-measure.
 * The reader's next wheel, pointer or key press hands scrolling back to them. Returns a function that stops; its
 * `active()` says whether it still follows.
 *
 * It follows for `duration` ms. With `untilSettled` it ends sooner, once the layout has come to rest: the height of
 * something in the scroller has changed since it began (a ResizeObserver delivery says so, or the layout read in a
 * frame), and then `SETTLED_FRAMES` frames running brought no other change (no delivery, the same heights), found the
 * position where `resolve` puts it, and no slice of a large diff near the view still waiting to draw. The reader is
 * followed until then, so a late change still has their place kept; when no height changes, for `duration`. */
/** Frames running at rest after which a follow `untilSettled` ends. */
const SETTLED_FRAMES = 3;

export function followScrollAnchor(
  scroller: HTMLElement,
  resolve: () => number | undefined,
  duration = 1000,
  { untilSettled = false }: { untilSettled?: boolean } = {}
): (() => void) & { active: () => boolean } {
  const until = performance.now() + duration;
  const inputs = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;
  let frame = 0;
  let stopped = false;
  // With untilSettled: each child's height as the follow began and as last seen, whether any changed, and whether one
  // changed since the last frame.
  const heights = new Map<Element, number>();
  let changed = false;
  let delivered = false;
  /** Frames running that found the layout at rest. */
  let quiet = 0;
  let observer: ResizeObserver | undefined;
  if (untilSettled) {
    for (const child of scroller.children) heights.set(child, child.getBoundingClientRect().height);
    observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
        const before = heights.get(entry.target);
        if (before !== undefined && Math.abs(height - before) >= 0.5) changed = delivered = true;
        heights.set(entry.target, height);
      }
    });
    // Any change of height inside the scroller changes the height of one of its children.
    for (const child of scroller.children) observer.observe(child, { box: 'border-box' });
  }
  const stop = () => {
    stopped = true;
    cancelAnimationFrame(frame);
    clearTimeout(listen);
    observer?.disconnect();
    for (const type of inputs) scroller.removeEventListener(type, stop);
  };
  const step = () => {
    if (performance.now() > until || !scroller.isConnected || scroller.clientHeight === 0) {
      stop();
      return;
    }
    const top = resolve();
    let inPlace = false;
    if (top !== undefined) {
      const target = Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
      if (Math.abs(target - scroller.scrollTop) > 1) scroller.scrollTop = target;
      else inPlace = true;
    }
    if (untilSettled) {
      // A change made since the last rendering shows in the layout `resolve` just read, before any delivery.
      for (const child of scroller.children) {
        const height = child.getBoundingClientRect().height;
        const before = heights.get(child);
        if (before !== undefined && Math.abs(height - before) >= 0.5) changed = delivered = true;
        heights.set(child, height);
      }
      quiet = changed && !delivered && inPlace && !diffsDrawingNear(scroller) ? quiet + 1 : 0;
      if (quiet >= SETTLED_FRAMES) {
        stop();
        return;
      }
      delivered = false;
    }
    frame = requestAnimationFrame(step);
  };
  // The key that switched layouts may still be on its way to the scroller. Only later input stops following.
  const listen = setTimeout(() => {
    for (const type of inputs) scroller.addEventListener(type, stop, { passive: true });
  });
  frame = requestAnimationFrame(step);
  const active = () => !stopped && performance.now() <= until && scroller.isConnected;
  noteFollower(scroller, active);
  return Object.assign(stop, { active });
}

/** Hold a scroll target in place for `duration` ms while content around it renders. Corrections run in a
 * ResizeObserver callback, after layout and before paint, so the target does not flicker. When browser scroll
 * anchoring moves scrollTop and the target stays put, that is accepted. Any other scroll comes from the reader, a
 * link or find in page: it wins and ends the hold, as does the reader's wheel, pointer or key press. Returns a
 * function that stops. */
export function holdScrollTarget(scroller: HTMLElement, resolve: () => number | undefined, duration = 1000) {
  const inputs = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;
  let expected = scroller.scrollTop;
  let stopped = false;
  const check = () => {
    if (stopped) return;
    if (!scroller.isConnected || scroller.clientHeight === 0) {
      stop();
      return;
    }
    const top = resolve();
    if (top === undefined) return;
    const target = Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
    if (Math.abs(scroller.scrollTop - expected) > 1) {
      if (Math.abs(target - scroller.scrollTop) > 1) {
        stop();
        return;
      }
    } else if (Math.abs(target - scroller.scrollTop) > 1) scroller.scrollTop = target;
    expected = scroller.scrollTop;
  };
  const observer = new ResizeObserver(check);
  const timer = setTimeout(stop, duration);
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    observer.disconnect();
    scroller.removeEventListener('scroll', check);
    for (const type of inputs) scroller.removeEventListener(type, stop);
  }
  // Any change of height inside the scroller changes the height of one of its children.
  for (const child of scroller.children) observer.observe(child);
  scroller.addEventListener('scroll', check, { passive: true });
  for (const type of inputs) scroller.addEventListener(type, stop, { passive: true });
  noteFollower(scroller, () => !stopped);
  /** Whether the hold still corrects the position. */
  return Object.assign(stop, { active: () => !stopped });
}

/**
 * Keeps `element` where it is in the view while a change it caused lays out: a file header whose Viewed box was ticked,
 * as its block folds, other blocks of the file fold with it, and code above changes height. Whatever moved it, scroll
 * anchoring included, is made up after layout and before paint (ResizeObserver), so the header stays put and only what
 * is below it moves. For `duration` ms; the reader's wheel, pointer, key or touch ends it at once, as does any scroll that
 * moves it (a link, find, a jump), and while it holds,
 * the Explanation's landing hold leaves the scroller to it (noteFollower). Returns a function that stops.
 */
export function keepInPlace(element: HTMLElement, duration = 1000) {
  // Changes' stream or the Explanation's document (ChangesDiff's DIFF_SCROLLER).
  const scroller = element.closest<HTMLElement>('.commit-diff-stream, [data-diff-scroller]');
  if (!scroller) return () => {};
  const inputs = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;
  const top = () => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const place = top();
  let stopped = false;
  let height = scroller.scrollHeight;
  let at = scroller.scrollTop;
  const correct = () => {
    if (stopped) return;
    if (!element.isConnected || !scroller.clientHeight) {
      stop();
      return;
    }
    height = scroller.scrollHeight;
    const shift = top() - place;
    at = scroller.scrollTop;
    if (Math.abs(shift) > 1) {
      scroller.scrollTop += shift;
      at = scroller.scrollTop;
      noteLayout({ kind: 'keep-in-place', where: scroller.className, scrollTop: Math.round(scroller.scrollTop), shift: Math.round(shift) });
    }
  };
  // A scroll event that finds the scroll where this left it (one queued before the change), or that comes with a
  // change of the content's height (scroll anchoring, the end of the document coming up), is the change's: made up as
  // the change is. Any other scroll that moves the element is a link, find, a jump or the reader's: it wins, and the
  // hold ends.
  const scrolled = () => {
    if (stopped) return;
    if (Math.abs(scroller.scrollTop - at) <= 1 || scroller.scrollHeight !== height) correct();
    else if (Math.abs(top() - place) > 1) {
      noteLayout({ kind: 'keep-in-place', where: scroller.className, scrollTop: Math.round(scroller.scrollTop), detail: `another scroll moved it ${Math.round(top() - place)}px: let go` });
      stop();
    } else at = scroller.scrollTop;
  };
  const observer = new ResizeObserver(correct);
  const timer = setTimeout(stop, duration);
  function stop() {
    if (stopped) return;
    stopped = true;
    noteLayout({ kind: 'keep-in-place', where: scroller?.className ?? '', scrollTop: Math.round(scroller?.scrollTop ?? 0), detail: 'stopped' });
    clearTimeout(timer);
    observer.disconnect();
    scroller?.removeEventListener('scroll', scrolled);
    for (const type of inputs) window.removeEventListener(type, stop, { capture: true });
  }
  // Its own block and every box around it up to the scroller, and the scroller's content: a change of height
  // anywhere shows in one of them, whatever wraps the content.
  for (const child of scroller.children) observer.observe(child);
  for (let box: HTMLElement | null = element; box && box !== scroller; box = box.parentElement) observer.observe(box);
  scroller.addEventListener('scroll', scrolled, { passive: true });
  // Added after the event that ticked the box has passed, so that event does not end it.
  queueMicrotask(() => {
    if (!stopped) for (const type of inputs) window.addEventListener(type, stop, { capture: true, passive: true });
  });
  noteFollower(scroller, () => !stopped);
  noteLayout({ kind: 'keep-in-place', where: scroller.className, scrollTop: Math.round(scroller.scrollTop), detail: `hold at ${Math.round(place)}` });
  return stop;
}

/** Scroll to a target that can move while lazily drawn content changes height on the way. A destination computed
 * before a smooth scroll begins goes stale as the chunks it passes render, and browser scroll anchoring cannot
 * help: that content is below the anchor. So when the scroll ends it is put on the target itself, which is then
 * held for `settle` ms while what it landed on renders (#288). Aiming the smooth scroll again as the target moves
 * restarts its easing every frame, so it crawls. The reader's wheel, pointer or key press, or the returned
 * function, stops it; its `active()` says whether the scroll or the hold after it is still going. */
export function scrollToMovingTarget(
  scroller: HTMLElement,
  resolve: () => number | undefined,
  { smooth, settle = 1000, limit = 5000 }: { smooth: boolean; settle?: number; limit?: number }
) {
  const clamp = (top: number) => Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
  const inputs = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;
  let stopped = false;
  let hold: ReturnType<typeof holdScrollTarget> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  /** A smooth scroll is on its way and has not landed. */
  let scrolling = false;
  const active = () => !stopped && (scrolling || !!hold?.active());
  const detach = () => {
    scrolling = false;
    clearTimeout(timer);
    scroller.removeEventListener('scrollend', land);
    for (const type of inputs) scroller.removeEventListener(type, stop);
  };
  function stop() {
    stopped = true;
    detach();
    hold?.();
  }
  function land() {
    detach();
    if (stopped || !scroller.isConnected || scroller.clientHeight === 0) return;
    // Only a scroll that ended where it aimed, or where scroll anchoring moved that as the target moved, is
    // followed. Anything else was another scroll, from a link, find in page or code, and it wins.
    const top = resolve();
    if (top === undefined) return;
    const target = clamp(top);
    const position = scroller.scrollTop;
    if (position < Math.min(destination, target) - 2 || position > Math.max(destination, target) + 2) return;
    if (Math.abs(target - position) > 1) scroller.scrollTo({ top: target, behavior: 'instant' });
    hold = holdScrollTarget(scroller, resolve, settle);
  }
  const first = resolve();
  if (first === undefined) return Object.assign(stop, { active });
  const destination = clamp(first);
  // A smooth scroll that has nowhere to go never ends with scrollend.
  if (!smooth || Math.abs(destination - scroller.scrollTop) <= 1) {
    scroller.scrollTo({ top: destination, behavior: 'instant' });
    land();
    return Object.assign(stop, { active });
  }
  scroller.scrollTo({ top: destination, behavior: 'smooth' });
  scrolling = true;
  // Noted once on its way: the hold it lands in notes itself (holdScrollTarget).
  noteFollower(scroller, active);
  scroller.addEventListener('scrollend', land);
  for (const type of inputs) scroller.addEventListener(type, stop, { passive: true });
  timer = setTimeout(stop, limit);
  return Object.assign(stop, { active });
}

/**
 * Before a file shows more lines on its own, such as a short function opening whole once its scope is known (#393):
 * keeps the first line in view where it is, when the top of the view is inside `block`. Lines are found again by
 * number, type and column, since the diff they are in may grow above them.
 *
 * A jump goes elsewhere, and it aims anew each frame, so it follows lines that open on its way by itself: while one is
 * on its way nothing is kept, and a jump that takes off ends the keeping. Held here, the reader's old line would be put
 * back every frame the jump scrolled away from it, and the jump would land where it began (a topic's crumb, #683).
 */
export function keepDiffLineInView(block: HTMLElement) {
  const scroller = block.closest<HTMLElement>('.commit-diff-stream, [data-diff-scroller]');
  if (!scroller?.clientHeight) return;
  const where = scroller.className.split(' ', 1)[0] || scroller.localName;
  if (jumpOnItsWay()) {
    noteLayout({ kind: 'keep-line', where, scrollTop: Math.round(scroller.scrollTop), detail: 'a jump is on its way' });
    return;
  }
  const jump = latestJump();
  const top = scroller.getBoundingClientRect().top;
  const bounds = block.getBoundingClientRect();
  // A file that starts at the top of the view, as after a jump to it, keeps its start there instead.
  if (bounds.top >= top - 1 || bounds.bottom <= top) return;
  const column = (element: HTMLElement) => (element.closest('[data-deletions]') && !element.closest('[data-additions]') ? 'before' : 'after');
  const find = (match: (element: HTMLElement) => boolean) => {
    for (const host of block.querySelectorAll<HTMLElement>('diffs-container')) {
      if (host.getBoundingClientRect().bottom <= top) continue;
      for (const element of host.shadowRoot?.querySelectorAll<HTMLElement>('[data-line]') ?? []) if (match(element)) return element;
    }
  };
  const line = find((element) => {
    const rect = element.getBoundingClientRect();
    return rect.height > 0 && rect.top >= top;
  });
  if (!line) return;
  const key = { line: line.dataset.line, type: line.dataset.lineType, column: column(line) };
  const offset = line.getBoundingClientRect().top - top;
  noteLayout({ kind: 'keep-line', where, scrollTop: Math.round(scroller.scrollTop), detail: `${key.column}:${key.line}` });
  const stop = followScrollAnchor(scroller, () => {
    if (latestJump() !== jump) {
      noteLayout({ kind: 'keep-line', where, scrollTop: Math.round(scroller.scrollTop), detail: 'a jump took off' });
      stop();
      return undefined;
    }
    const current = line.isConnected ? line : find((e) => e.dataset.line === key.line && e.dataset.lineType === key.type && column(e) === key.column);
    const rect = current?.getBoundingClientRect();
    return rect?.height ? scroller.scrollTop + rect.top - scroller.getBoundingClientRect().top - offset : undefined;
  });
}
