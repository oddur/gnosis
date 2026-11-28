import { useEffect, useSyncExternalStore } from 'react';
import type { PrActionState } from './pr-actions';
import { batchProblem, type SuggestionPick, type ThreadSuggestion } from './suggestion-commit';

/**
 * The renderer's side of applying suggestions (#405): each PR's batch, the suggestions applied in this session, and
 * whether this sign-in may commit to a PR's branch. In memory: a batch lasts while Gnosis runs, through a head change
 * or a refused commit, and main checks every suggestion in it again before it commits.
 */

const batches = new Map<string, ThreadSuggestion[]>();
const applied = new Map<string, string>();
const listeners = new Set<() => void>();
const EMPTY: ThreadSuggestion[] = [];
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const pickKey = (pick: Pick<SuggestionPick, 'commentId' | 'block'>) => `${pick.commentId}:${pick.block}`;

export const suggestionBatch = {
  get: (prUrl: string) => batches.get(prUrl) ?? EMPTY,
  /** Adds `suggestion` unless the batch rules refuse it; returns the reason when they do. */
  add(prUrl: string, suggestion: ThreadSuggestion): string | undefined {
    const batch = suggestionBatch.get(prUrl);
    const problem = batchProblem(batch, suggestion);
    if (problem) return problem;
    if (batch.some((s) => pickKey(s) === pickKey(suggestion))) return undefined;
    batches.set(prUrl, [...batch, suggestion]);
    emit();
    return undefined;
  },
  remove(prUrl: string, picks: readonly Pick<SuggestionPick, 'commentId' | 'block'>[]) {
    const keys = new Set(picks.map(pickKey));
    const next = suggestionBatch.get(prUrl).filter((s) => !keys.has(pickKey(s)));
    if (next.length) batches.set(prUrl, next);
    else batches.delete(prUrl);
    emit();
  },
  clear(prUrl: string) {
    if (batches.delete(prUrl)) emit();
  },
  /** The commit that applied a suggestion in this session, by its comment and block. */
  appliedIn: (pick: Pick<SuggestionPick, 'commentId' | 'block'>) => applied.get(pickKey(pick)),
  markApplied(prUrl: string, picks: readonly SuggestionPick[], oid: string) {
    for (const pick of picks) applied.set(pickKey(pick), oid);
    // The comment's other alternatives no longer apply to these lines either.
    const comments = new Set(picks.map((pick) => pick.commentId));
    suggestionBatch.remove(
      prUrl,
      suggestionBatch.get(prUrl).filter((s) => comments.has(s.commentId))
    );
  },
};

export function useSuggestionBatch(prUrl: string | undefined) {
  return useSyncExternalStore(subscribe, () => (prUrl ? suggestionBatch.get(prUrl) : EMPTY));
}
export function useAppliedSuggestion(pick: Pick<SuggestionPick, 'commentId' | 'block'>) {
  return useSyncExternalStore(subscribe, () => suggestionBatch.appliedIn(pick));
}

/** Whether this sign-in may commit to the PR's head branch: GitHub's answer, read once per PR for a short while. */
export interface PushAccess {
  canPush: boolean;
  reason?: string;
  /** Show the reason: someone who can write to the repository expects to commit, so a fork's setting is news to them. */
  explain: boolean;
}
const ACCESS_TTL_MS = 30_000;
const RETRY_MS = 2_000;
interface AccessEntry {
  at: number;
  value?: PushAccess;
  read?: Promise<void>;
  /** Failed reads in a row: the next one waits longer, up to the TTL. */
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
}
const access = new Map<string, AccessEntry>();
/** Mounted readers per PR: only a PR on screen is read again when its answer expires. */
const readers = new Map<string, number>();
const accessOf = (state: PrActionState): PushAccess => ({
  canPush: state.canPushToHead === true,
  reason: state.canPushToHead ? undefined : (state.pushBlockedReason ?? 'You can’t commit to this PR’s branch.'),
  explain: state.state === 'OPEN' && !state.archived && (state.canWrite || state.headRepoCanWrite === true),
});
const nextReadIn = (entry: AccessEntry) =>
  entry.failures ? Math.min(ACCESS_TTL_MS, RETRY_MS * 2 ** (entry.failures - 1)) : ACCESS_TTL_MS;
function readAccess(prUrl: string) {
  const entry: AccessEntry = access.get(prUrl) ?? { at: 0, failures: 0 };
  access.set(prUrl, entry);
  if (entry.read || Date.now() - entry.at < nextReadIn(entry)) return;
  clearTimeout(entry.timer);
  entry.read = Promise.resolve()
    .then(() => window.electronAPI.getPrActionState(prUrl))
    .then(
      (state) => {
        entry.value = accessOf(state);
        entry.failures = 0;
      },
      // Unknown access shows no controls: fail closed, and ask again soon.
      () => {
        entry.value = undefined;
        entry.failures++;
      }
    )
    .finally(() => {
      entry.at = Date.now();
      entry.read = undefined;
      emit();
      // Read again when the answer expires, while the PR is on screen.
      entry.timer = setTimeout(() => {
        if ((readers.get(prUrl) ?? 0) > 0) readAccess(prUrl);
      }, nextReadIn(entry));
    });
}
export const pushAccess = {
  /** After a commit, or a head change: read it again. The last answer shows until the new one arrives. */
  expire(prUrl: string) {
    const entry = access.get(prUrl);
    if (!entry) return;
    entry.at = 0;
    if ((readers.get(prUrl) ?? 0) > 0) readAccess(prUrl);
  },
};
export function usePushAccess(prUrl: string | undefined): PushAccess | undefined {
  const value = useSyncExternalStore(subscribe, () => (prUrl ? access.get(prUrl)?.value : undefined));
  useEffect(() => {
    if (!prUrl) return;
    readers.set(prUrl, (readers.get(prUrl) ?? 0) + 1);
    readAccess(prUrl);
    return () => {
      const left = (readers.get(prUrl) ?? 1) - 1;
      if (left > 0) readers.set(prUrl, left);
      else readers.delete(prUrl);
    };
  }, [prUrl]);
  return value;
}
