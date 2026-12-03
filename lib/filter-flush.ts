/**
 * Writes unsaved queue filter edits when the queue page's effects are cleaned up: when it unmounts, and when
 * `<Activity>` hides it, as opening a PR tab does. React cleans up a hidden tree's effects, which also cancels the
 * debounced save (src/pages/HomePage.tsx), so an edit made under 300 ms before would otherwise never be written.
 *
 * The edits hold the shared store (`workbenchStore.hold()`), so a read from before them cannot replace them. That hold
 * is released once the write settles, written or not, and only that hold: an edit made after the page shows again
 * takes a hold of its own, which this write must not release early. With no edits waiting, the hold goes at once.
 */
export function flushPendingFilters<T>(
  pending: { current: T | null },
  hold: { current: (() => void) | null },
  write: (filters: T) => Promise<unknown>
): void {
  const release = hold.current;
  hold.current = null;
  const filters = pending.current;
  pending.current = null;
  if (filters === null) {
    release?.();
    return;
  }
  let written: Promise<unknown>;
  try {
    written = write(filters);
  } catch {
    // A write that could not even start has settled: nothing is on its way.
    written = Promise.resolve();
  }
  void written.catch(() => {}).finally(() => release?.());
}
