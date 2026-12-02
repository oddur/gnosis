import { createContext, useContext, useEffect, useRef, type RefObject } from 'react';
import type { SymbolLinkScope } from './SymbolLink';
import { syntaxLanguage } from '../lib/syntax-scope';
import { codeLine, datasetUp, lineOf, rangeIn, textOffsetIn } from '../lib/diff-code-dom';
import { identifierAt, resolveDiffIdentifier, type DiffIdentifier, type DiffPlace } from '../lib/diff-symbol-jump';

/**
 * ⌘-click (Ctrl-click off macOS) a name in a diff to go to the symbol it names, when this PR changes it
 * (lib/diff-symbol-jump.ts). While the modifier is held, a name under the pointer that resolves is underlined and the
 * pointer turns into a hand; a plain click or drag selects text as before. The selection actions offer the same jump as
 * "Go to <name>" (components/ReviewSelectionActions.tsx), for the keyboard.
 *
 * Nothing is drawn per name: the pointer's position is read when it moves with the modifier held, and the one name
 * under it is underlined with a CSS highlight (`::highlight(gnosis-symbol-link)`, ChangesDiff's stylesheet).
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
  return identifier && { identifier, place };
}

const HIGHLIGHT = 'gnosis-symbol-link';
/** Set on the diff's host while a name under the pointer links: the diff's stylesheet turns the pointer into a hand. */
const HOVER = 'data-symbol-link-hover';
const mac = () => window.electronAPI.platform === 'darwin';
const held = (event: MouseEvent | KeyboardEvent) => (mac() ? event.metaKey : event.ctrlKey);
const isModifier = (key: string) => key === (mac() ? 'Meta' : 'Control');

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

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let shown: { host: Element; highlight: Highlight; id: string; range: Range } | undefined;
    let pointer: { x: number; y: number } | undefined;
    // The modifier as last seen: a scroll carries no keys.
    let down = false;
    let frame = 0;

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
    const clear = () => {
      if (!shown) return;
      shown.host.removeAttribute(HOVER);
      if (CSS.highlights.get(HIGHLIGHT) === shown.highlight) CSS.highlights.delete(HIGHLIGHT);
      shown = undefined;
    };
    const show = (x: number, y: number) => {
      const found = hit(x, y);
      if (!found) {
        clear();
        return;
      }
      const { startContainer, startOffset } = found.range;
      if (
        shown?.id === found.target.id &&
        shown.range.startContainer === startContainer &&
        shown.range.startOffset === startOffset
      )
        return;
      clear();
      const highlight = new Highlight(found.range);
      CSS.highlights.set(HIGHLIGHT, highlight);
      found.host.setAttribute(HOVER, found.target.name);
      shown = { host: found.host, highlight, id: found.target.id, range: found.range };
    };
    const move = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
      down = held(event);
      if (down) show(pointer.x, pointer.y);
      else clear();
    };
    const leave = () => {
      pointer = undefined;
      clear();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (!isModifier(event.key)) return;
      down = true;
      if (pointer) show(pointer.x, pointer.y);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (!isModifier(event.key)) return;
      down = false;
      clear();
    };
    const blur = () => {
      down = false;
      clear();
    };
    // The diff moves under a still pointer: the name under it is another one.
    const scrolled = () => {
      if (down && pointer) show(pointer.x, pointer.y);
    };
    const wheel = (event: WheelEvent) => {
      down = held(event);
      if (!down) clear();
      // The wheel's scroll lands after this event: look again once it has.
      else {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(scrolled);
      }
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
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', blur);
    return () => {
      cancelAnimationFrame(frame);
      clear();
      container.removeEventListener('pointermove', move);
      container.removeEventListener('pointerleave', leave);
      container.removeEventListener('pointerdown', press, true);
      container.removeEventListener('mousedown', press, true);
      container.removeEventListener('click', click, true);
      container.removeEventListener('wheel', wheel);
      document.removeEventListener('scroll', scrolled, { capture: true });
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', blur);
    };
  }, [containerRef]);
  return null;
}
