import { useSyncExternalStore } from 'react';

/**
 * Collapse viewed files and Collapse test files in Changes: one-shot folds of the files shown now, never a filter that
 * stays. A file shows collapsed when it is Viewed (components/PrFileInspection.tsx) or folded here, unless the reader
 * opened it since (a jump, Show file, or a change to its Viewed mark). Folds are kept in memory by each file's revision
 * key only: a new revision, or a new session, starts with none.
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

// Each folded file's fold, by its key: a number that grows with every fold, so a file folded again closes again.
const folds = new Map<string, number>();
let count = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Folds the files: each shows collapsed until the reader opens it. Returns how many it folded. */
export function foldFiles(keys: readonly string[]): number {
  if (!keys.length) return 0;
  count++;
  for (const key of keys) folds.set(key, count);
  changed();
  return keys.length;
}

/** The reader opened the file: it is no longer folded. */
export function unfoldFile(key: string): void {
  if (folds.delete(key)) changed();
}

/** The file's fold, or 0 when it is not folded. */
export function foldOf(key: string): number {
  return folds.get(key) ?? 0;
}

/** The file's fold, live: 0 when it is not folded. */
export function useFold(key: string): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => foldOf(key)
  );
}

/** Tests only: no file folded. */
export function resetFolds(): void {
  folds.clear();
  changed();
}
