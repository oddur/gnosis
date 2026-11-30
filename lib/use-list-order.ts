import { useLayoutEffect, useRef } from 'react';
import { useEntryMenusOpen } from './entry-menu-state';

/** Keep menu targets in place while still applying refreshed row content. */
export function useListOrder<T>(sorted: T[], key: (item: T) => string): T[] {
  const menusOpen = useEntryMenusOpen();
  const order = useRef<string[]>([]);
  useLayoutEffect(() => { if (!menusOpen) order.current = sorted.map(key); });
  if (!menusOpen || !order.current.length) return sorted;
  const positions = new Map(order.current.map((id, index) => [id, index]));
  return [...sorted].sort((a, b) => (positions.get(key(a)) ?? Infinity) - (positions.get(key(b)) ?? Infinity));
}

/**
 * Whether a reorder should put the anchor row back where it was. `renderScrollTop` is the list's scrollTop when the
 * reordering render started, before its commit: the commit itself may move scrollTop (the virtualizer's size
 * corrections, the browser's scroll anchoring, clamping a shorter list), and that must not count. A scroll before
 * the render that the anchor has not seen (its scroll event not yet dispatched, as after scrollIntoView) makes the
 * anchor stale: restoring it would undo the scroll and move another row under the pointer. While a settle for the
 * same row is in flight, its own scroll writes are expected, so it continues. A row that left the list is not
 * restored.
 */
export function restorableAnchor(
  anchor: { id: string; scrollTop: number },
  renderScrollTop: number | undefined,
  ids: readonly string[],
  settling?: string
): boolean {
  if (!ids.includes(anchor.id)) return false;
  if (settling === anchor.id || renderScrollTop === undefined) return true;
  return Math.abs(renderScrollTop - anchor.scrollTop) < 1;
}

/** Preserve a visible selected row (or the top visible row) across reorderings. */
export function useListScrollAnchor(parent: HTMLElement | null, ids: string[], selected?: string | null, reveal?: (index: number) => void) {
  const previous = useRef('');
  const anchor = useRef<{ id: string; offset: number; scrollTop: number } | undefined>(undefined);
  const pending = useRef<{ id: string; offset: number; stable: number; attempts: number } | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const settleRef = useRef(() => {});
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  // Where the list was when this render started, before its commit can move it (see restorableAnchor).
  const renderScrollTop = useRef<number | undefined>(undefined);
  renderScrollTop.current = parent?.scrollTop;
  const captureRef = useRef(() => {});
  captureRef.current = () => {
    if (!parent || pending.current) return;
    const bounds = parent.getBoundingClientRect();
    const rows = [...parent.querySelectorAll<HTMLElement>('[data-queue-id]')];
    const visible = rows.filter(row => { const r = row.getBoundingClientRect(); return r.bottom > bounds.top && r.top < bounds.bottom; });
    const row = visible.find(row => row.dataset.queueId === selectedRef.current) ?? visible.at(0);
    anchor.current = row ? { id: row.dataset.queueId ?? '', offset: row.getBoundingClientRect().top - bounds.top, scrollTop: parent.scrollTop } : undefined;
  };
  // Virtual rows are measured after mounting. Keep the same anchor through those
  // measurements, then release it once the layout has settled for two frames.
  settleRef.current = () => {
    const target = pending.current;
    if (!parent || !target) return;
    const row = [...parent.querySelectorAll<HTMLElement>('[data-queue-id]')].find(row => row.dataset.queueId === target.id);
    if (row) {
      const delta = row.getBoundingClientRect().top - parent.getBoundingClientRect().top - target.offset;
      target.stable = Math.abs(delta) < 1 ? target.stable + 1 : 0;
      parent.scrollTop += delta;
    } else reveal?.(ids.indexOf(target.id));
    // The settle's own scroll is seen: a reorder before the next frame compares with where it put the list.
    if (anchor.current?.id === target.id) anchor.current = { ...anchor.current, offset: target.offset, scrollTop: parent.scrollTop };
    target.attempts++;
    if (target.stable >= 2 || target.attempts >= 12) {
      pending.current = undefined;
      captureRef.current();
    } else frame.current = requestAnimationFrame(() => { frame.current = undefined; settleRef.current(); });
  };
  useLayoutEffect(() => {
    if (!parent) { previous.current = ''; anchor.current = undefined; pending.current = undefined; return; }
    const signature = JSON.stringify(ids);
    const current = anchor.current;
    if (previous.current && previous.current !== signature && current && restorableAnchor(current, renderScrollTop.current, ids, pending.current?.id)) {
      pending.current = { id: current.id, offset: current.offset, stable: 0, attempts: 0 };
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      settleRef.current();
    }
    previous.current = signature;
    captureRef.current();
  });
  useLayoutEffect(() => {
    if (!parent) return;
    const capture = () => captureRef.current();
    const cancel = () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      pending.current = undefined;
      capture();
    };
    parent.addEventListener('scroll', capture, { passive: true });
    parent.addEventListener('wheel', cancel, { passive: true });
    parent.addEventListener('pointerdown', cancel);
    parent.addEventListener('keydown', cancel);
    return () => {
      cancel();
      parent.removeEventListener('scroll', capture);
      parent.removeEventListener('wheel', cancel);
      parent.removeEventListener('pointerdown', cancel);
      parent.removeEventListener('keydown', cancel);
    };
  }, [parent]);
}
