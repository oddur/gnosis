/**
 * Pierre's file tree (@pierre/trees 1.0.0, FileTreeView) drops a right-click while its list is scrolling: a row's
 * `onContextMenu` returns early while `isScrollingRef` is set, which lasts until 50 ms after the last scroll event and is
 * mirrored by `data-is-scrolling` on the list and root elements. A right-click during a trackpad's momentum scroll, or
 * just after the tree scrolled a row into view, opened no menu at all.
 *
 * This keeps that right-click and sends it again, to the same row, once the tree stops scrolling. Pierre then opens its
 * menu as for any right-click, after the scroll that would have closed it. The replay goes to the row's current element
 * (rows are recycled as the list scrolls), at the same point inside the row; a row no longer drawn gets nothing. A later
 * pointer press or key press is a new action, and cancels the pending right-click.
 */
export type ContextMenuReplay = {
  /** Call from the tree host's capture-phase `contextmenu` handler. True when the right-click is held for a replay. */
  capture: (event: MouseEvent) => boolean;
  /** Drops a pending right-click; for unmount. */
  dispose: () => void;
};

const ROW_PATH = 'data-item-path';
const SCROLLING = 'data-is-scrolling';
const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

function rowOf(event: Event): Element | undefined {
  return event.composedPath().find((node): node is Element => node instanceof Element && node.hasAttribute(ROW_PATH));
}

/** The element drawn for the path now: the row clicked when it is still that path's, else a canonical (not sticky) one. */
function currentRow(row: Element, root: ParentNode, path: string): Element | undefined {
  if (row.isConnected && row.getAttribute(ROW_PATH) === path) return row;
  const rows = [...root.querySelectorAll(`[${ROW_PATH}]`)].filter(
    (element) => element.isConnected && element.getAttribute(ROW_PATH) === path
  );
  return rows.find((element) => element.getAttribute('data-file-tree-sticky-row') !== 'true') ?? rows[0];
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
    const button = event.button;
    const view = row.ownerDocument.defaultView;
    // Read now: a row recycled away is detached, and its own root is then itself.
    const root = row.getRootNode() as ParentNode;
    const replay = () => {
      if (scrolling.hasAttribute(SCROLLING)) return;
      stop();
      const target = currentRow(row, root, path);
      if (!target) return;
      const at = target.getBoundingClientRect();
      const again = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        composed: true,
        button,
        clientX: at.left + offset.x,
        clientY: at.top + offset.y,
        view,
      });
      replayed.add(again);
      target.dispatchEvent(again);
    };
    const observer = new MutationObserver(replay);
    observer.observe(scrolling, { attributes: true, attributeFilter: [SCROLLING] });
    // A modifier held for a Control-click is part of this right-click, not a new action.
    const onKey = (key: KeyboardEvent) => {
      if (!MODIFIERS.has(key.key)) stop();
    };
    const stop = () => {
      observer.disconnect();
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
