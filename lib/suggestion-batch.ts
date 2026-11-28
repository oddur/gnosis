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
    suggestionBatch.remove(prUrl, picks);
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
const access = new Map<string, { at: number; value?: PushAccess; read?: Promise<void> }>();
const accessOf = (state: PrActionState): PushAccess => ({
  canPush: state.canPushToHead === true,
  reason: state.canPushToHead ? undefined : (state.pushBlockedReason ?? 'You can’t commit to this PR’s branch.'),
  explain: state.state === 'OPEN' && !state.archived && (state.canWrite || state.headRepoCanWrite === true),
});
function readAccess(prUrl: string) {
  const saved = access.get(prUrl);
  if (saved && (saved.read || Date.now() - saved.at < ACCESS_TTL_MS)) return;
  const entry: { at: number; value?: PushAccess; read?: Promise<void> } = { at: Date.now(), value: saved?.value };
  entry.read = Promise.resolve()
    .then(() => window.electronAPI.getPrActionState(prUrl))
    .then(
      (state) => {
        entry.value = accessOf(state);
      },
      // Unknown access shows no controls: fail closed.
      () => {
        entry.value = undefined;
      }
    )
    .finally(() => {
      entry.at = Date.now();
      entry.read = undefined;
      emit();
    });
  access.set(prUrl, entry);
}
export const pushAccess = {
  /** After a commit, or a head change: read it again. */
  forget(prUrl: string) {
    access.delete(prUrl);
    emit();
  },
};
export function usePushAccess(prUrl: string | undefined): PushAccess | undefined {
  const value = useSyncExternalStore(subscribe, () => (prUrl ? access.get(prUrl)?.value : undefined));
  const forgotten = useSyncExternalStore(subscribe, () => !!prUrl && !access.has(prUrl));
  useEffect(() => {
    if (prUrl) readAccess(prUrl);
  }, [prUrl, forgotten]);
  return value;
}
