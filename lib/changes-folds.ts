import { useSyncExternalStore } from 'react';

/**
 * Collapse viewed files and Collapse test files in Changes: one-shot folds of the files shown now, never a filter that
 * stays. A file shows collapsed when it is Viewed (components/PrFileInspection.tsx) or folded here, unless the reader
 * opened it since (a jump, Show file). Collapse viewed files folds the Viewed files that show open: a jump opened them, or
 * their ticks hold them open. Folds belong to the view that made them (its `scope`): another view of the same
 * file never shows them, and they go when the view closes. They are kept in memory by each file's revision key only.
 *
 * A change to a file's Viewed mark, from anywhere (its checkbox, the tree, V, an undo, Reset viewed, a symbol tick),
 * ends its fold: each fold remembers the mark it was made with, and `syncFolds` drops the ones whose mark changed.
 */

/** What a collapse action folds. */
export type CollapseKind = 'viewed' | 'tests';

/** The keys of the files a collapse action folds, in the order given. */
export function collapseTargets<T>(
  files: readonly T[],
  kind: CollapseKind,
  read: { key: (file: T) => string; viewed: (file: T) => boolean; test: (file: T) => boolean }
): string[] {
  return files.filter((file) => (kind === 'viewed' ? read.viewed(file) : read.test(file))).map(read.key);
}

interface Fold {
  /** Grows with every fold, so a file folded again closes again. */
  n: number;
  /** Its Viewed mark when folded: the fold ends once the mark changes. */
  viewed: boolean;
}
const scopes = new Map<string, Map<string, Fold>>();
// The last jump each file of a view handled: one seen again when the file mounts again is not a new jump.
const jumps = new Map<string, Map<string, object>>();
// The view's Viewed files that show open now (a jump, held by its ticks): what Collapse viewed files folds.
const openViewed = new Map<string, Set<string>>();
let count = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Folds the view's files: each shows collapsed until the reader opens it. Returns how many it folded. */
export function foldFiles(scope: string, keys: readonly string[], isViewed: (key: string) => boolean): number {
  if (!keys.length) return 0;
  count++;
  const folds = scopes.get(scope) ?? new Map<string, Fold>();
  scopes.set(scope, folds);
  for (const key of keys) folds.set(key, { n: count, viewed: isViewed(key) });
  changed();
  return keys.length;
}

/** The reader opened the file: it is no longer folded in the view. */
export function unfoldFile(scope: string | undefined, key: string): void {
  if (scope !== undefined && scopes.get(scope)?.delete(key)) changed();
}

/**
 * Drops the view's folds of files it no longer shows (`live`, an older revision) and of files whose Viewed mark
 * changed since. Without `live`, drops every fold of the view: it closed.
 */
export function syncFolds(scope: string, isViewed: (key: string) => boolean, live?: ReadonlySet<string>): void {
  const handled = jumps.get(scope);
  if (handled) for (const key of handled.keys()) if (!live || !live.has(key)) handled.delete(key);
  if (!live) jumps.delete(scope);
  const folds = scopes.get(scope);
  if (!folds) return;
  let dropped = false;
  for (const [key, fold] of folds)
    if (!live || !live.has(key) || isViewed(key) !== fold.viewed) {
      folds.delete(key);
      dropped = true;
    }
  if (!folds.size) scopes.delete(scope);
  if (dropped) changed();
}

/**
 * Whether the jump is new to the file in the view, noting it: false for the jump it handled already, seen again when
 * the file mounts again (scrolled back into view), which must not open a file folded since.
 */
export function newJump(scope: string | undefined, key: string, jump: object | undefined): boolean {
  if (scope === undefined || !jump) return true;
  const handled = jumps.get(scope) ?? new Map<string, object>();
  jumps.set(scope, handled);
  if (handled.get(key) === jump) return false;
  handled.set(key, jump);
  return true;
}

/** Notes whether a Viewed file of the view shows open now; its unmount says false. */
export function setOpenViewed(scope: string, key: string, open: boolean): void {
  const keys = openViewed.get(scope) ?? new Set<string>();
  if (keys.has(key) === open) return;
  if (open) keys.add(key);
  else keys.delete(key);
  if (keys.size) openViewed.set(scope, keys);
  else openViewed.delete(scope);
  changed();
}

const openViewedText = (scope: string) => [...(openViewed.get(scope) ?? [])].sort().join('\n');
/** The view's Viewed files that show open now, live. */
export function useOpenViewed(scope: string): ReadonlySet<string> {
  const text = useSyncExternalStore(subscribe, () => openViewedText(scope));
  return new Set(text ? text.split('\n') : []);
}

/** The file's fold in the view, or 0 when it is not folded. A fold whose Viewed mark changed reads 0 at once. */
export function foldOf(scope: string | undefined, key: string, viewed: boolean): number {
  const fold = scope === undefined ? undefined : scopes.get(scope)?.get(key);
  return fold && fold.viewed === viewed ? fold.n : 0;
}

/** The file's fold in the view, live: 0 when it is not folded. */
export function useFold(scope: string | undefined, key: string, viewed: boolean): number {
  return useSyncExternalStore(subscribe, () => foldOf(scope, key, viewed));
}

/** Tests only: no file folded. */
export function resetFolds(): void {
  scopes.clear();
  jumps.clear();
  openViewed.clear();
  changed();
}
