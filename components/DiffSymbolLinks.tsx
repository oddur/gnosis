import { createContext, useContext, useEffect, useRef, type RefObject } from 'react';
import { SymbolLinkContext, type SymbolLinkScope } from './SymbolLink';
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
 * the Explanation provides `DiffSymbolLinkContext` to go to its own section first.
 */

/**
 * A diff's own scope, ahead of the page's: the Explanation's code column, whose comments keep the page's. `null` turns
 * the jump off: a commit, a range or a stack's combined diff is not the PR's own changes the links resolve against.
 */
export const DiffSymbolLinkContext = createContext<SymbolLinkScope | null | undefined>(undefined);

/** Where a name in a diff resolves and goes. */
export function useDiffSymbolLinks(): SymbolLinkScope | undefined {
  const own = useContext(DiffSymbolLinkContext);
  const page = useContext(SymbolLinkContext);
  return own === null ? undefined : (own ?? page);
}

/** The name at a column of a diff row, and where it sits: the row's file (else `path`), line and side. */
export function diffNameAt(
  row: HTMLElement,
  column: number,
  path?: string,
  url?: string
): { identifier: DiffIdentifier; place: DiffPlace } | undefined {
  const identifier = identifierAt(row.textContent, column);
  if (!identifier) return undefined;
  const line = lineOf(row);
  return {
    identifier,
    place: {
      path: datasetUp(row, 'filePath') ?? path,
      url,
      line: line?.line,
      side: line?.type === 'deletion' ? 'before' : 'after',
    },
  };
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

export function DiffSymbolLinks({
  containerRef,
  path,
  url,
}: {
  containerRef: RefObject<HTMLElement | null>;
  /** The file, when the diff does not tag its rows with one (Changes shows one file). */
  path?: string;
  /** The PR the file belongs to (a stack lists several). */
  url?: string;
}) {
  const scope = useDiffSymbolLinks();
  const latest = useRef({ scope, path, url });
  latest.current = { scope, path, url };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let shown: { host: Element; highlight: Highlight; id: string; range: Range } | undefined;
    let pointer: { x: number; y: number; root: Node } | undefined;

    /** The changed symbol the name under a point goes to, with its range and the diff's host. */
    const hit = (x: number, y: number, root: Node) => {
      const { scope, path, url } = latest.current;
      if (!scope) return undefined;
      const caretAt = document.caretPositionFromPoint.bind(document) as CaretFromPoint;
      const caret = caretAt(x, y, root instanceof ShadowRoot ? { shadowRoots: [root] } : undefined);
      if (!caret) return undefined;
      const row = codeLine(caret.offsetNode);
      if (!row) return undefined;
      const rowRoot = row.getRootNode();
      const host = rowRoot instanceof ShadowRoot ? rowRoot.host : row;
      if (!container.contains(host)) return undefined;
      const name = diffNameAt(row, textOffsetIn(row, caret.offsetNode, caret.offset), path, url);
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
    const show = (x: number, y: number, root: Node) => {
      const found = hit(x, y, root);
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
    const rootOf = (event: Event) => {
      const first = event.composedPath()[0];
      return first instanceof Node ? first.getRootNode() : document;
    };

    const move = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY, root: rootOf(event) };
      if (held(event)) show(pointer.x, pointer.y, pointer.root);
      else clear();
    };
    const leave = () => {
      pointer = undefined;
      clear();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (isModifier(event.key) && pointer) show(pointer.x, pointer.y, pointer.root);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (isModifier(event.key)) clear();
    };
    // A press on a name that links is the jump's: no selection starts and the diff does not take it as a line click.
    const press = (event: MouseEvent) => {
      if (event.button !== 0 || !held(event) || !hit(event.clientX, event.clientY, rootOf(event))) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const click = (event: MouseEvent) => {
      if (event.button !== 0 || !held(event)) return;
      const found = hit(event.clientX, event.clientY, rootOf(event));
      if (!found) return;
      event.preventDefault();
      event.stopPropagation();
      clear();
      latest.current.scope?.open(found.target);
    };

    container.addEventListener('pointermove', move, { passive: true });
    container.addEventListener('pointerleave', leave);
    container.addEventListener('pointerdown', press, true);
    container.addEventListener('mousedown', press, true);
    container.addEventListener('click', click, true);
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', clear);
    return () => {
      clear();
      container.removeEventListener('pointermove', move);
      container.removeEventListener('pointerleave', leave);
      container.removeEventListener('pointerdown', press, true);
      container.removeEventListener('mousedown', press, true);
      container.removeEventListener('click', click, true);
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', clear);
    };
  }, [containerRef]);
  return null;
}
