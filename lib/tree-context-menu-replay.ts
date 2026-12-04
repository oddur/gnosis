/**
 * Pierre's file tree (@pierre/trees 1.0.0, FileTreeView) drops a right-click while its list is scrolling: a row's
 * `onContextMenu` returns early while `isScrollingRef` is set, which lasts until 50 ms after the last scroll event and is
 * mirrored by `data-is-scrolling` on the list and root elements. Both are set and cleared together: by that timer, or by
 * the scroll effect's cleanup, which runs only when the tree unmounts or its layout options change (its dependencies are
 * the controller, item height, overscan, sticky folders and initial viewport height). A right-click during a trackpad's
 * momentum scroll, or just after the tree scrolled a row into view, opened no menu at all.
 *
 * This keeps that right-click and sends it again, to the same row, once the tree stops scrolling. Pierre then opens its
 * menu as for any right-click, after the scroll that would have closed it. The replay goes to the row's current element
 * (rows are recycled as the list scrolls), at the same point inside the row. Nothing is sent when that point is no
 * longer over the row the reader chose: the row moved more than its height after the right-click, is no longer drawn,
 * is only parked (kept for focus, out of view), or the point is outside the tree's scroll viewport. A later pointer
 * press or non-modifier key press is a new action and cancels the held right-click, as do the list being replaced and
 * MAX_WAIT_MS passing.
 */
export type ContextMenuReplay = {
  /** Call from the tree host's capture-phase `contextmenu` handler. True when the right-click is held for a replay. */
  capture: (event: MouseEvent) => boolean;
  /** Drops a pending right-click; for unmount. */
  dispose: () => void;
};

const ROW_PATH = 'data-item-path';
const SCROLLING = 'data-is-scrolling';
const SCROLLER = '[data-file-tree-virtualized-scroll]';
/** Longer than a trackpad's momentum scroll; a right-click still held then is dropped. */
export const MAX_WAIT_MS = 3000;
/** Keys that are held, or toggle, rather than act: holding one (Control for a Control-click) is no new action. */
const MODIFIERS = new Set([
  'Alt', 'AltGraph', 'CapsLock', 'Control', 'Fn', 'FnLock', 'Hyper', 'Meta', 'NumLock', 'OS', 'ScrollLock', 'Shift',
  'Super', 'Symbol', 'SymbolLock',
]);

function rowOf(event: Event): Element | undefined {
  return event.composedPath().find((node): node is Element => node instanceof Element && node.hasAttribute(ROW_PATH));
}

const drawn = (element: Element, path: string) =>
  element.isConnected && element.getAttribute(ROW_PATH) === path && element.getAttribute('data-item-parked') !== 'true';

/** The element drawn for the path now: the row clicked when it is still that path's, else a canonical (not sticky) one. */
function currentRow(row: Element, root: ParentNode, path: string): Element | undefined {
  if (drawn(row, path)) return row;
  const rows = [...root.querySelectorAll(`[${ROW_PATH}]`)].filter((element) => drawn(element, path));
  return rows.find((element) => element.getAttribute('data-file-tree-sticky-row') !== 'true') ?? rows[0];
}

/** The right-click again, as the same kind of event with the same buttons and keys, at a new point. */
function again(event: MouseEvent, view: Window | null, x: number, y: number): MouseEvent {
  const init: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view,
    button: event.button,
    buttons: event.buttons,
    clientX: x,
    clientY: y,
    screenX: event.screenX + (x - event.clientX),
    screenY: event.screenY + (y - event.clientY),
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  };
  const types = view as (Window & { PointerEvent?: typeof PointerEvent; MouseEvent: typeof MouseEvent }) | null;
  const Pointer = types?.PointerEvent;
  if (Pointer && event instanceof Pointer)
    return new Pointer('contextmenu', { ...init, pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary });
  return new (types?.MouseEvent ?? MouseEvent)('contextmenu', init);
}

export function createContextMenuReplay(): ContextMenuReplay {
  const replayed = new WeakSet<Event>();
  let cancel: (() => void) | undefined;

  const capture = (event: MouseEvent) => {
    if (replayed.has(event)) return false;
    const row = rowOf(event);
    const scrolling = row?.closest(`[${SCROLLING}]`);
    const path = row?.getAttribute(ROW_PATH);
    if (!row || !scrolling || !path) return false;
    cancel?.();
    // Pierre prevents it too; the system menu must not open in its place.
    event.preventDefault();
    const rect = row.getBoundingClientRect();
    const offset = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const view = row.ownerDocument.defaultView;
    // Read now: a row recycled away is detached, and its own root is then itself.
    const root = row.getRootNode() as ParentNode & Node;
    const replay = () => {
      // The list replaced (remounted): its flag will never clear.
      if (!scrolling.isConnected) {
        stop();
        return;
      }
      if (scrolling.hasAttribute(SCROLLING)) return;
      stop();
      const target = currentRow(row, root, path);
      if (!target) return;
      const at = target.getBoundingClientRect();
      // Scrolled on, past the row: the pointer is over another row now, and the menu would be for one not chosen.
      if (Math.abs(at.top - rect.top) > Math.max(at.height, rect.height)) return;
      const x = at.left + offset.x;
      const y = at.top + offset.y;
      const viewport = target.closest(SCROLLER)?.getBoundingClientRect();
      if (viewport && (y < viewport.top || y >= viewport.bottom)) return;
      const next = again(event, view, x, y);
      replayed.add(next);
      target.dispatchEvent(next);
    };
    const observer = new MutationObserver(replay);
    observer.observe(scrolling, { attributes: true, attributeFilter: [SCROLLING] });
    observer.observe(root, { childList: true, subtree: true });
    const onKey = (key: KeyboardEvent) => {
      if (!MODIFIERS.has(key.key)) stop();
    };
    const backstop = setTimeout(() => stop(), MAX_WAIT_MS);
    const stop = () => {
      observer.disconnect();
      clearTimeout(backstop);
      view?.removeEventListener('pointerdown', stop, true);
      view?.removeEventListener('keydown', onKey, true);
      if (cancel === stop) cancel = undefined;
    };
    view?.addEventListener('pointerdown', stop, true);
    view?.addEventListener('keydown', onKey, true);
    cancel = stop;
    return true;
  };

  return { capture, dispose: () => cancel?.() };
}
