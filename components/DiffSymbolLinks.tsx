import { createContext, useContext, useEffect, useRef, type RefObject } from 'react';
import type { SymbolLinkScope } from './SymbolLink';
import { syntaxLanguage } from '../lib/syntax-scope';
import { codeLine, datasetUp, lineOf, rangeIn, textOffsetIn } from '../lib/diff-code-dom';
import { identifierAt, resolvableIn, resolveDiffIdentifier, type DiffIdentifier, type DiffPlace } from '../lib/diff-symbol-jump';
import { revealHeld, subscribeReveal } from '../lib/symbol-reveal';
import { diffOutlinesVersion, subscribeDiffOutlines } from '../lib/diff-outlines';
import { isMac } from '../lib/platform';
import { clearSymbolUses, paintSymbolUses, symbolUseKey, symbolUses } from '../lib/symbol-uses';

/**
 * ⌘-click (Ctrl-click off macOS) a name in a diff to go to the symbol it names, when this PR changes it
 * (lib/diff-symbol-jump.ts). A name under the pointer that resolves has a dotted underline; with the modifier held it is
 * solid and the pointer turns into a hand. Holding the modifier on its own also underlines every such name in the rows
 * on screen (lib/symbol-reveal.ts), so the reader sees where they can go. A plain click or drag selects text as before. The selection actions offer the same jump as
 * "Go to <name>" (components/ReviewSelectionActions.tsx), for the keyboard.
 *
 * Nothing is drawn per name: the pointer's position is read when it moves, and the names are underlined with CSS
 * highlights (`::highlight(gnosis-symbol-link…)`, ChangesDiff's stylesheet). The reveal reads only the rows on screen,
 * at most MAX_REVEAL_ROWS of them, and keeps each row's names until its text or the resolver changes.
 * Changes and the Explanation draw their diffs with the same ChangesDiff, and both mount this beside their selection
 * actions, so the two behave alike. A click goes where a symbol link in review text goes (components/SymbolLink.tsx):
 * the Explanation's scope goes to its own section first.
 */

/**
 * A diff's scope: what names resolve against and where a click goes (the page's symbol links), and where a row of this
 * diff sits: its file as the PR names it, the PR (for a stack) and the head the diff shows. Changes and the
 * Explanation each provide one for their diffs; without one, or when `place` has no answer, nothing links. A commit, a
 * range or a stack's combined diff provides none: it is not the PR's own changes the links resolve against.
 */
export interface DiffSymbolScope extends SymbolLinkScope {
  place: (row: { path?: string; line?: number; side: 'after' | 'before' }) => DiffPlace | undefined;
}
export const DiffSymbolLinkContext = createContext<DiffSymbolScope | undefined>(undefined);

/** Where a name in a diff resolves and goes. */
export const useDiffSymbolLinks = (): DiffSymbolScope | undefined => useContext(DiffSymbolLinkContext);

/** The name at a column of a diff row, and where it sits, by the diff's scope. */
export function diffNameAt(
  row: HTMLElement,
  column: number,
  scope: DiffSymbolScope
): { identifier: DiffIdentifier; place: DiffPlace } | undefined {
  const line = lineOf(row);
  const place = scope.place({
    path: datasetUp(row, 'filePath'),
    line: line?.line,
    side: line?.type === 'deletion' ? 'before' : 'after',
  });
  if (!place?.path) return undefined;
  const identifier = identifierAt(row.textContent, column, syntaxLanguage(place.path));
  return identifier && { identifier, place: { ...place, text: row.textContent } };
}


/** The name under a ⌘-held pointer: a solid underline, and a hand for the pointer. */
const HIGHLIGHT = 'gnosis-symbol-link';
/** A name under the pointer without ⌘: a dotted underline, saying ⌘-click goes there. */
const HINT = 'gnosis-symbol-link-hint';
/** Every name on screen that goes somewhere, while ⌘ is held on its own (lib/symbol-reveal.ts). */
const ALL = 'gnosis-symbol-link-all';
/** Set on the diff's host while a name under the pointer links: the diff's stylesheet turns the pointer into a hand. */
const HOVER = 'data-symbol-link-hover';
const mac = isMac;
const held = (event: MouseEvent | KeyboardEvent) => (mac() ? event.metaKey : event.ctrlKey);

/** The last uses search, for the browser checks' timeout dumps (`window.__symbolUses`). */
const usesDebug: { key?: string; asked?: number; painted?: number; cleared?: number; rows?: number; ranges?: number } = {};
function noteUses(patch: Partial<typeof usesDebug>) {
  Object.assign(usesDebug, patch);
  (window as unknown as { __symbolUses?: typeof usesDebug }).__symbolUses = usesDebug;
}

/** Rows looked at per reveal, per diff (each DiffSymbolLinks): the rest wait for the next scroll. */
const MAX_REVEAL_ROWS = 400;
/** Each diff's revealed names; one highlight paints them all, so diffs on screen together do not replace each other. */
const revealed = new Map<object, Range[]>();
function paintRevealed() {
  const ranges = [...revealed.values()].flat();
  if (ranges.length) CSS.highlights.set(ALL, new Highlight(...ranges));
  else CSS.highlights.delete(ALL);
}
/** A row's linking names with the symbol each goes to, kept while its text, its place and the resolver are the same. */
const rowNames = new WeakMap<object, WeakMap<Element, { key: string; found: { start: number; end: number; use: string }[] }>>();

/** Chromium's `caretPositionFromPoint` takes the shadow roots to look into (the DOM lib's type does not say so yet). */
type CaretFromPoint = (
  x: number,
  y: number,
  options?: { shadowRoots?: ShadowRoot[] }
) => { offsetNode: Node; offset: number } | null;

/** The root of the innermost node under a point, through the diffs' shadow roots. */
function rootAt(x: number, y: number): Document | ShadowRoot {
  let root: Document | ShadowRoot = document;
  for (let element = document.elementFromPoint(x, y); element?.shadowRoot; ) {
    const inner: Element | null = element.shadowRoot.elementFromPoint(x, y);
    root = element.shadowRoot;
    if (!inner || inner === element) break;
    element = inner;
  }
  return root;
}

export function DiffSymbolLinks({ containerRef }: { containerRef: RefObject<HTMLElement | null> }) {
  const scope = useDiffSymbolLinks();
  const latest = useRef(scope);
  latest.current = scope;
  // What resolves changed (a file's symbols landed, a push): names on screen are revealed again while ⌘ is held.
  const scopeChanged = useRef<() => void>(() => {});
  useEffect(() => scopeChanged.current(), [scope]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const self = {};
    let shown: { host: Element; highlight: Highlight; name: string; id: string; range: Range } | undefined;
    // The symbol whose uses are tinted (lib/symbol-uses.ts): found once per hovered symbol, a frame after the hover.
    let uses: string | undefined;
    let usesFrame = 0;
    let pointer: { x: number; y: number } | undefined;
    // The modifier as last seen: a scroll carries no keys.
    let down = false;
    let frame = 0,
      revealFrame = 0;

    /** The changed symbol the name under a point goes to, with its range and the diff's host. */
    const hit = (x: number, y: number) => {
      const scope = latest.current;
      if (!scope) return undefined;
      const root = rootAt(x, y);
      const caretAt = document.caretPositionFromPoint.bind(document) as CaretFromPoint;
      const caret = caretAt(x, y, root instanceof ShadowRoot ? { shadowRoots: [root] } : undefined);
      if (!caret) return undefined;
      const row = codeLine(caret.offsetNode);
      if (!row) return undefined;
      const rowRoot = row.getRootNode();
      const host = rowRoot instanceof ShadowRoot ? rowRoot.host : row;
      if (!container.contains(host)) return undefined;
      const name = diffNameAt(row, textOffsetIn(row, caret.offsetNode, caret.offset), scope);
      if (!name) return undefined;
      const range = rangeIn(row, name.identifier.start, name.identifier.end);
      // The caret falls between characters: the point must be on the name itself, not the space beside it.
      if (!range || ![...range.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom))
        return undefined;
      const target = resolveDiffIdentifier(scope.resolver, name.identifier, name.place);
      return target && { target, range, host };
    };
    // Rows that change under a tint (the syntax worker re-renders their spans, which collapses its ranges): tinted again.
    const usesRows = new MutationObserver(() => refreshUses());
    const clearUses = () => {
      cancelAnimationFrame(usesFrame);
      usesFrame = 0;
      uses = undefined;
      usesRows.disconnect();
      clearSymbolUses(self);
      noteUses({ cleared: (usesDebug.cleared ?? 0) + 1 });
    };
    /**
     * Tints the uses of the symbol under the pointer among this view's rows on screen, a frame from now. A paint
     * already waiting stays: it reads the rows when it runs, and rows that change every frame (a large stream still
     * rendering) would otherwise put it off for good.
     */
    const paintUses = (key: string) => {
      noteUses({ key, asked: (usesDebug.asked ?? 0) + 1 });
      if (usesFrame) return;
      usesFrame = requestAnimationFrame(() => {
        usesFrame = 0;
        const scope = latest.current;
        if (!scope || uses === undefined) return;
        const rows = rowsOnScreen();
        usesRows.disconnect();
        for (const root of new Set(rows.map((row) => row.getRootNode())))
          usesRows.observe(root, { childList: true, subtree: true, characterData: true });
        const current = uses;
        const ranges = symbolUses(rows, (row) => namesIn(scope, row).map((one) => ({ key: one.use, range: () => rangeIn(row, one.start, one.end) })), current);
        paintSymbolUses(self, ranges);
        noteUses({ painted: (usesDebug.painted ?? 0) + 1, rows: rows.length, ranges: ranges.length });
      });
    };
    const showUses = (key: string) => {
      if (uses === key) return;
      uses = key;
      paintUses(key);
    };
    /** The same symbol still hovered, but its rows scrolled, changed or resolve anew: its uses are found again. */
    const refreshUses = () => {
      if (uses !== undefined) paintUses(uses);
    };
    const clearLink = () => {
      if (!shown) return;
      shown.host.removeAttribute(HOVER);
      if (CSS.highlights.get(shown.name) === shown.highlight) CSS.highlights.delete(shown.name);
      shown = undefined;
    };
    const clear = () => {
      clearUses();
      clearLink();
    };
    /** Underlines the linking name under a point: solid with ⌘ held (`strong`), dotted without. */
    const show = (x: number, y: number, strong: boolean) => {
      const found = hit(x, y);
      if (!found) {
        clear();
        return;
      }
      const name = strong ? HIGHLIGHT : HINT;
      const { startContainer, startOffset } = found.range;
      if (
        shown?.name === name &&
        shown.id === found.target.id &&
        shown.range.startContainer === startContainer &&
        shown.range.startOffset === startOffset
      )
        return;
      // Another use of the same symbol keeps its tint: only a new symbol looks for uses again.
      clearLink();
      showUses(symbolUseKey(found.target));
      const highlight = new Highlight(found.range);
      CSS.highlights.set(name, highlight);
      if (strong) found.host.setAttribute(HOVER, found.target.name);
      shown = { host: found.host, highlight, name, id: found.target.id, range: found.range };
    };

    /** This view's rows on screen, in order, at most MAX_REVEAL_ROWS of them. */
    const rowsOnScreen = (): HTMLElement[] => {
      const rows: HTMLElement[] = [];
      const bottom = innerHeight,
        right = innerWidth;
      for (const host of container.querySelectorAll('diffs-container')) {
        const box = host.getBoundingClientRect();
        if (box.bottom < 0 || box.top > bottom || box.right < 0 || box.left > right || !host.shadowRoot) continue;
        // Column by column: a split diff lists its old column's rows first, and a row below the screen ends only its
        // own column.
        for (const column of host.shadowRoot.querySelectorAll('[data-code]')) {
          const columnRows = [...column.querySelectorAll<HTMLElement>('[data-line]')];
          // Rows are in order: the first one on screen by halving, not by measuring every row above it.
          let low = 0,
            high = columnRows.length;
          while (low < high) {
            const middle = (low + high) >> 1;
            if (columnRows[middle].getBoundingClientRect().bottom < 0) low = middle + 1;
            else high = middle;
          }
          for (let at = low; at < columnRows.length; at++) {
            const row = columnRows[at];
            const rect = row.getBoundingClientRect();
            if (rect.height === 0) continue;
            if (rect.top > bottom || rows.length >= MAX_REVEAL_ROWS) break;
            rows.push(row);
          }
        }
      }
      return rows;
    };
    /** A row's linking names, from the cache while its text, place and the resolver are the same. */
    const namesIn = (scope: DiffSymbolScope, row: HTMLElement) => {
      let cache = rowNames.get(scope.resolver);
      if (!cache) rowNames.set(scope.resolver, (cache = new WeakMap()));
      const line = lineOf(row);
      const place = scope.place({
        path: datasetUp(row, 'filePath'),
        line: line?.line,
        side: line?.type === 'deletion' ? 'before' : 'after',
      });
      if (!place) return [];
      const text = row.textContent;
      // An outline landing (lib/diff-outlines.ts) can let a bare name in the row link.
      const key = `${diffOutlinesVersion()}\u0000${text}\u0000${place.path ?? ''}\u0000${place.url ?? ''}\u0000${place.headSha ?? ''}\u0000${place.side}\u0000${place.line ?? ''}`;
      let known = cache.get(row);
      if (known?.key !== key)
        cache.set(
          row,
          (known = { key, found: resolvableIn(scope.resolver, text, place).map((one) => ({ start: one.start, end: one.end, use: symbolUseKey(one.target) })) })
        );
      return known.found;
    };
    /** Every linking name in this diff's rows on screen, painted with the others' (lib/symbol-reveal.ts). */
    const reveal = () => {
      const scope = latest.current;
      const ranges: Range[] = [];
      if (scope && revealHeld()) {
        watchRows();
        for (const row of rowsOnScreen())
          for (const one of namesIn(scope, row)) {
            const range = rangeIn(row, one.start, one.end);
            if (range) ranges.push(range);
          }
      }
      if (ranges.length) revealed.set(self, ranges);
      else if (!revealed.delete(self)) return;
      paintRevealed();
    };
    const revealSoon = () => {
      if (!revealHeld()) return;
      cancelAnimationFrame(revealFrame);
      revealFrame = requestAnimationFrame(reveal);
    };
    // While ⌘ is held, rows that mount or change (a jump opens another file, a lazy file renders) are revealed too:
    // the diffs' hosts in this view, and the rows in each one's shadow root.
    const rows = new MutationObserver(revealSoon);
    let watched = new WeakSet<Node>();
    const watchRows = () => {
      if (!watched.has(container)) {
        watched.add(container);
        rows.observe(container, { childList: true, subtree: true });
      }
      for (const host of container.querySelectorAll('diffs-container'))
        if (host.shadowRoot && !watched.has(host.shadowRoot)) {
          watched.add(host.shadowRoot);
          rows.observe(host.shadowRoot, { childList: true, subtree: true, characterData: true });
        }
    };
    const unwatchRows = () => {
      rows.disconnect();
      // Every root watched since, re-attached ones included, is watched afresh next time.
      watched = new WeakSet<Node>();
    };
    const sized = new ResizeObserver(revealSoon);
    scopeChanged.current = () => {
      revealSoon();
      refreshUses();
    };

    const move = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
      down = held(event);
      show(pointer.x, pointer.y, down);
    };
    const leave = () => {
      pointer = undefined;
      clear();
    };
    // ⌘ pressed or released over a still pointer, and every name on screen with it.
    const revealChanged = () => {
      down = revealHeld();
      if (pointer) show(pointer.x, pointer.y, down);
      if (down) {
        watchRows();
        sized.observe(container);
      } else {
        unwatchRows();
        sized.disconnect();
      }
      reveal();
    };
    const blur = () => {
      down = false;
      clear();
    };
    // The diff moves under a still pointer: the name under it is another one, and others come into view.
    const scrolled = () => {
      if (pointer) show(pointer.x, pointer.y, down);
      refreshUses();
      revealSoon();
    };
    const wheel = (event: WheelEvent) => {
      down = held(event);
      // The wheel's scroll lands after this event: look again once it has.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(scrolled);
    };
    // A press on a name that links is the jump's: no selection starts. It still reaches the page, so a press outside
    // a popover closes it.
    const press = (event: MouseEvent) => {
      if (event.button === 0 && held(event) && hit(event.clientX, event.clientY)) event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      if (event.button !== 0 || !held(event)) return;
      const found = hit(event.clientX, event.clientY);
      if (!found) return;
      event.preventDefault();
      event.stopPropagation();
      clear();
      latest.current?.open(found.target);
    };

    container.addEventListener('pointermove', move, { passive: true });
    container.addEventListener('pointerleave', leave);
    container.addEventListener('pointerdown', press, true);
    container.addEventListener('mousedown', press, true);
    container.addEventListener('click', click, true);
    container.addEventListener('wheel', wheel, { passive: true });
    document.addEventListener('scroll', scrolled, { capture: true, passive: true });
    window.addEventListener('resize', revealSoon);
    window.addEventListener('blur', blur);
    const stopReveal = subscribeReveal(revealChanged);
    const stopOutlines = subscribeDiffOutlines(revealSoon);
    // A diff that mounts while ⌘ is held (Changes shown again after a jump) reveals at once.
    if (revealHeld()) revealChanged();
    return () => {
      scopeChanged.current = () => {};
      rows.disconnect();
      usesRows.disconnect();
      sized.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(revealFrame);
      cancelAnimationFrame(usesFrame);
      clear();
      stopReveal();
      stopOutlines();
      if (revealed.delete(self)) paintRevealed();
      container.removeEventListener('pointermove', move);
      container.removeEventListener('pointerleave', leave);
      container.removeEventListener('pointerdown', press, true);
      container.removeEventListener('mousedown', press, true);
      container.removeEventListener('click', click, true);
      container.removeEventListener('wheel', wheel);
      document.removeEventListener('scroll', scrolled, { capture: true });
      window.removeEventListener('resize', revealSoon);
      window.removeEventListener('blur', blur);
    };
  }, [containerRef]);
  return null;
}
