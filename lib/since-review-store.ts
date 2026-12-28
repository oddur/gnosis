import { useSyncExternalStore } from 'react';
import { registerSettled } from './test-settled';
import { interdiffFileFor, interdiffFileView, type Interdiff, type InterdiffFileView } from './since-review';

/**
 * The renderer's comparisons for "Changes since your review" (lib/since-review.ts), per PR, baseline and head. The PR
 * view registers the comparison of each of its PRs (lib/use-since-review.ts); diffs in Changes and in the Explanation
 * read the file they show from the registered one, so both surfaces show the same changes. A comparison never changes
 * once read, so it is kept for the session. A failed read is tried again after `RETRY_MS`.
 */
export type InterdiffState = Interdiff | { kind: 'loading' } | { kind: 'failed'; at: number };
const RETRY_MS = 30_000;
const states = new Map<string, InterdiffState>();
const views = new Map<string, InterdiffFileView | null>();
/** The comparison each PR's view shows now, by owner (a PR view), newest last. */
const registered = new Map<symbol, readonly Pair[]>();
const listeners = new Set<() => void>();
let version = 0;
const notify = () => {
  version++;
  for (const listener of listeners) listener();
};
// The PR's base commit is part of the key: after a retarget, the same baseline and head compare against another base.
const key = (url: string, from: string, to: string, baseSha = '') => `${url}\u0000${from}\u0000${to}\u0000${baseSha}`;
type Pair = { url: string; from: string; to: string; baseSha?: string };
let settled = false;
function registerReadsSettled() {
  if (settled || typeof window === 'undefined' || !window.__gnosisSettled) return;
  settled = true;
  registerSettled('since-review', () => {
    const loading = [...states.values()].filter((state) => state.kind === 'loading').length;
    return loading ? `${loading} comparisons since the review are loading` : true;
  });
}

/**
 * Reads a comparison once. A failed read is tried again after `RETRY_MS`, or at once with `force` (the window got
 * focus, the PR was refreshed). Without the API (an older preload) the read fails, so nothing waits for it.
 */
export function loadInterdiff(url: string, from: string, to: string, force = false, baseSha?: string): void {
  registerReadsSettled();
  const id = key(url, from, to, baseSha);
  const state = states.get(id);
  if (state && (state.kind !== 'failed' || (!force && Date.now() - state.at < RETRY_MS))) return;
  const read = typeof window === 'undefined' ? undefined : window.electronAPI.sinceReviewInterdiff;
  if (!read) {
    states.set(id, { kind: 'failed', at: Date.now() });
    notify();
    return;
  }
  states.set(id, { kind: 'loading' });
  notify();
  // The PR's base commit lets main compare the PR's own patch then and now after a rebase (lib/since-review-rebase.ts).
  void read({ url, from, to, ...(baseSha ? { baseSha } : {}) })
    .then((value) => states.set(id, value ?? { kind: 'failed', at: Date.now() }))
    .catch(() => states.set(id, { kind: 'failed', at: Date.now() }))
    .finally(notify);
}
/** Tries every failed comparison of `pairs` again: after `RETRY_MS`, or at once with `force`. */
export function retryFailed(pairs: readonly Pair[], force = false): void {
  for (const pair of pairs) if (states.get(key(pair.url, pair.from, pair.to, pair.baseSha))?.kind === 'failed') loadInterdiff(pair.url, pair.from, pair.to, force, pair.baseSha);
}
export { RETRY_MS as INTERDIFF_RETRY_MS };
export const interdiffState = (url: string, from: string, to: string, baseSha?: string): InterdiffState | undefined => states.get(key(url, from, to, baseSha));

/** The PR view shows these comparisons; returns the cleanup that unregisters them. */
export function registerComparisons(owner: symbol, pairs: readonly Pair[]): () => void {
  registered.set(owner, pairs);
  notify();
  return () => {
    registered.delete(owner);
    notify();
  };
}
/** The comparison registered for a PR at `headSha`, newest registration first; undefined when none is. */
export function registeredComparison(url: string, headSha: string): { from: string; to: string; baseSha?: string; state?: InterdiffState } | undefined {
  for (const pairs of [...registered.values()].reverse()) {
    const pair = pairs.find((one) => one.url === url && one.to === headSha);
    if (pair) return { from: pair.from, to: pair.to, ...(pair.baseSha ? { baseSha: pair.baseSha } : {}), state: states.get(key(url, pair.from, pair.to, pair.baseSha)) };
  }
  return undefined;
}

/** One file's comparison, parsed once, for a PR file at `headSha`; undefined when no comparison is ready for it. */
export function interdiffFileAt(url: string, headSha: string, path: string, previousPath?: string): InterdiffFileView | null | undefined {
  const comparison = registeredComparison(url, headSha);
  if (comparison?.state?.kind !== 'files') return undefined;
  const id = `${key(url, comparison.from, comparison.to, comparison.baseSha)}\u0000${path}\u0000${previousPath ?? ''}`;
  if (views.has(id)) return views.get(id);
  const file = interdiffFileFor(comparison.state.files, path, previousPath);
  const view = file ? interdiffFileView(file) : null;
  views.set(id, view);
  return view;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
/** Re-renders on every change of the store. */
export function useSinceReviewStore(): number {
  return useSyncExternalStore(subscribe, () => version);
}

/** The PR's changed files at each baseline (lib/since-review.ts `revertedFiles`): a set, `null` when unreadable. */
const baselineFiles = new Map<string, ReadonlySet<string> | null | 'loading'>();
/** Reads the PR's files at a baseline once per session; undefined while loading, null when they can't be read. */
export function baselineFilesOf(url: string, baseSha: string, baseline: string): ReadonlySet<string> | null | undefined {
  const id = `${url}\u0000${baseline}`;
  const known = baselineFiles.get(id);
  if (known !== undefined) return known === 'loading' ? undefined : known;
  const read = typeof window === 'undefined' ? undefined : window.electronAPI.sinceReviewBaselineFiles;
  if (!read) {
    baselineFiles.set(id, null);
    return null;
  }
  baselineFiles.set(id, 'loading');
  void read({ url, baseSha, baseline })
    .then((paths) => baselineFiles.set(id, paths ? new Set(paths) : null))
    .catch(() => baselineFiles.set(id, null))
    .finally(notify);
  return undefined;
}
