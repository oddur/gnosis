import { useEffect, useSyncExternalStore } from 'react';
import type { PrActionState } from './pr-actions';
import { batchProblem, type SuggestionPick, type ThreadSuggestion } from './suggestion-commit';
import { useGitHubAccess } from './use-github-access';

/**
 * The renderer's side of applying suggestions (#405): each PR's batch, the suggestions applied in this session, and
 * whether this sign-in may commit to a PR's branch. In memory: a batch lasts while Gnosis runs, through a head change
 * or a refused commit, and main checks every suggestion in it again before it commits.
 *
 * Everything is kept per signed-in account and PR, by a scope (`useSuggestionScope`): another account never sees this
 * one's batch, applied state or push access. Without a known account there is no scope, and no controls.
 */

/** `<login>\n<prUrl>`. */
export type SuggestionScope = string;
const urlOf = (scope: SuggestionScope) => scope.slice(scope.indexOf('\n') + 1);
const accountOf = (scope: SuggestionScope) => scope.slice(0, scope.indexOf('\n'));

/** The scope for this PR under the signed-in account, or undefined while the account is unknown. */
export function useSuggestionScope(prUrl: string | undefined): SuggestionScope | undefined {
  const login = useGitHubAccess()?.login;
  return login && prUrl ? `${login}\n${prUrl}` : undefined;
}

const batches = new Map<SuggestionScope, ThreadSuggestion[]>();
const applied = new Map<string, string>();
const listeners = new Set<() => void>();
const EMPTY: ThreadSuggestion[] = [];
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const pickKey = (pick: Pick<SuggestionPick, 'commentId' | 'block'>) => `${pick.commentId}:${pick.block}`;
const appliedKey = (scope: SuggestionScope, pick: Pick<SuggestionPick, 'commentId' | 'block'>) =>
  `${accountOf(scope)}\n${pickKey(pick)}`;

export const suggestionBatch = {
  get: (scope: SuggestionScope) => batches.get(scope) ?? EMPTY,
  /** Adds `suggestion` unless the batch rules refuse it; returns the reason when they do. */
  add(scope: SuggestionScope, suggestion: ThreadSuggestion): string | undefined {
    const batch = suggestionBatch.get(scope);
    const problem = batchProblem(batch, suggestion);
    if (problem) return problem;
    if (batch.some((s) => pickKey(s) === pickKey(suggestion))) return undefined;
    batches.set(scope, [...batch, suggestion]);
    emit();
    return undefined;
  },
  remove(scope: SuggestionScope, picks: readonly Pick<SuggestionPick, 'commentId' | 'block'>[]) {
    const keys = new Set(picks.map(pickKey));
    const next = suggestionBatch.get(scope).filter((s) => !keys.has(pickKey(s)));
    if (next.length) batches.set(scope, next);
    else batches.delete(scope);
    emit();
  },
  clear(scope: SuggestionScope) {
    if (batches.delete(scope)) emit();
  },
  /** The commit that applied a suggestion in this session, by its comment and block. */
  appliedIn: (scope: SuggestionScope, pick: Pick<SuggestionPick, 'commentId' | 'block'>) =>
    applied.get(appliedKey(scope, pick)),
  markApplied(scope: SuggestionScope, picks: readonly SuggestionPick[], oid: string) {
    for (const pick of picks) applied.set(appliedKey(scope, pick), oid);
    // The comment's other alternatives no longer apply to these lines either.
    const comments = new Set(picks.map((pick) => pick.commentId));
    suggestionBatch.remove(
      scope,
      suggestionBatch.get(scope).filter((s) => comments.has(s.commentId))
    );
  },
};

export function useSuggestionBatch(scope: SuggestionScope | undefined) {
  return useSyncExternalStore(subscribe, () => (scope ? suggestionBatch.get(scope) : EMPTY));
}
export function useAppliedSuggestion(scope: SuggestionScope | undefined, pick: Pick<SuggestionPick, 'commentId' | 'block'>) {
  return useSyncExternalStore(subscribe, () => (scope ? suggestionBatch.appliedIn(scope, pick) : undefined));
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
  /** Expired while a read was in flight: that read's answer may be from before the change, so read once more. */
  stale?: boolean;
  /** Failed reads in a row: the next one waits longer, up to the TTL. */
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
}
const access = new Map<SuggestionScope, AccessEntry>();
/** Mounted readers per scope: only a PR on screen is read again when its answer expires. */
const readers = new Map<SuggestionScope, number>();
const accessOf = (state: PrActionState): PushAccess => ({
  canPush: state.canPushToHead === true,
  reason: state.canPushToHead ? undefined : (state.pushBlockedReason ?? 'You can’t commit to this PR’s branch.'),
  explain: state.state === 'OPEN' && !state.archived && (state.canWrite || state.headRepoCanWrite === true),
});
const nextReadIn = (entry: AccessEntry) =>
  entry.failures ? Math.min(ACCESS_TTL_MS, RETRY_MS * 2 ** (entry.failures - 1)) : ACCESS_TTL_MS;
const onScreen = (scope: SuggestionScope) => (readers.get(scope) ?? 0) > 0;
function readAccess(scope: SuggestionScope) {
  const entry: AccessEntry = access.get(scope) ?? { at: 0, failures: 0 };
  access.set(scope, entry);
  if (entry.read || Date.now() - entry.at < nextReadIn(entry)) return;
  clearTimeout(entry.timer);
  entry.stale = false;
  entry.read = Promise.resolve()
    .then(() => window.electronAPI.getPrActionState(urlOf(scope)))
    .then((state) => {
      // Main answers for the account signed in now: an answer for another account is not this scope's.
      if (state.account && state.account !== accountOf(scope)) throw new Error('Another account answered.');
      entry.value = accessOf(state);
      entry.failures = 0;
    })
    // A failed read keeps the last answer, which main checks again at the write, and asks again soon. With no answer
    // yet, access stays unknown and no controls show: fail closed.
    .catch(() => {
      entry.failures++;
    })
    .finally(() => {
      entry.at = entry.stale ? 0 : Date.now();
      entry.read = undefined;
      emit();
      if (entry.stale && onScreen(scope)) {
        readAccess(scope);
        return;
      }
      // Read again when the answer expires, while the PR is on screen.
      entry.timer = setTimeout(() => {
        if (onScreen(scope)) readAccess(scope);
      }, nextReadIn(entry));
    });
}
export const pushAccess = {
  /** After a commit, or a head change: read it again. The last answer shows until the new one arrives. */
  expire(scope: SuggestionScope) {
    const entry = access.get(scope);
    if (!entry) return;
    entry.at = 0;
    if (entry.read) entry.stale = true;
    else if (onScreen(scope)) readAccess(scope);
  },
};
export function usePushAccess(scope: SuggestionScope | undefined): PushAccess | undefined {
  const value = useSyncExternalStore(subscribe, () => (scope ? access.get(scope)?.value : undefined));
  useEffect(() => {
    if (!scope) return;
    readers.set(scope, (readers.get(scope) ?? 0) + 1);
    readAccess(scope);
    return () => {
      const left = (readers.get(scope) ?? 1) - 1;
      if (left > 0) readers.set(scope, left);
      else readers.delete(scope);
    };
  }, [scope]);
  return value;
}
