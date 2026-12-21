import { useEffect, useRef, useState } from 'react';
import { useGitHubAccess } from './use-github-access';
import type { PrArtifactsResult, PrArtifactsTarget } from './pr-artifacts';

interface ArtifactsState {
  key: string;
  values: Partial<Record<string, PrArtifactsResult>>;
  /** The head a read failed at, per PR, until a read of that PR succeeds. */
  failed: Partial<Record<string, string>>;
}

/** A forced read still owed for one PR. Only the read it started may clear it. */
export interface PendingRead {
  user: boolean;
}

/** Per identity, subject and PR (`id`): the head last asked for, and a forced read still owed. */
export interface ArtifactReads {
  heads: Map<string, string>;
  pending: Map<string, PendingRead>;
}

/**
 * The read to make for one PR when the effect runs. A user refresh owes a forced, interactive read. A new head owes a
 * forced background read, unless one is owed already. What is owed stays until `settleArtifactRead` for that read.
 */
export function owedArtifactRead(reads: ArtifactReads, id: string, headSha: string, user: boolean) {
  const previous = reads.heads.get(id);
  if (user) reads.pending.set(id, { user: true });
  else if (previous !== undefined && previous !== headSha && !reads.pending.has(id)) reads.pending.set(id, { user: false });
  reads.heads.set(id, headSha);
  return reads.pending.get(id);
}

/**
 * A read resolved or failed. It clears the owed read only if it was the one made for it, not an earlier or later one.
 * A failed forced read is settled too: the next one waits for a Refresh or a new head, instead of repeating on every
 * render, and a failed Refresh does not leave interactive priority behind.
 */
export function settleArtifactRead(reads: ArtifactReads, id: string, owed: PendingRead | undefined) {
  if (owed && reads.pending.get(id) === owed) reads.pending.delete(id);
}

/** The account and token Gnosis reads with. A new sign-in, account or scope set reads again from scratch. */
export function artifactsIdentity(access: ReturnType<typeof useGitHubAccess>): string {
  return access ? JSON.stringify([access.login, access.tokenKind ?? null, access.scopes ?? null]) : '';
}

/**
 * What the view shows for one PR: commits compare with the head Checks shows now. A list read at another head is
 * `outdated` until a read at this head lands.
 */
export function artifactsAtHead(
  value: PrArtifactsResult | undefined,
  headSha: string,
  failedHead?: string
): PrArtifactsResult | undefined {
  if (value?.state !== 'ok') return value;
  const head = headSha.toLowerCase();
  if (value.headSha === head) return value;
  return { ...value, headSha: head, outdated: true, ...(failedHead?.toLowerCase() === head ? { refreshFailed: true } : {}) };
}

/**
 * The artifacts of each PR in a subject, read while Checks is open. The first read can come from the client's HTTP
 * cache. A new head (a push) or `refresh` forces a fresh read, and that force stays owed for the PR until a forced
 * read of it resolves, so a re-run of the effect can't drop it. A failed read keeps what was shown and logs:
 * artifacts are optional, so an error never takes space in Checks. A 404 (`unavailable`) hides the feature.
 */
export function usePrArtifacts(targets: readonly PrArtifactsTarget[], scope: string, enabled: boolean) {
  const identity = artifactsIdentity(useGitHubAccess());
  const key = `${identity}#${scope}`;
  const signature = targets.map((t) => `${t.url}@${t.headSha}`).join('|');
  const [state, setState] = useState<ArtifactsState>({ key, values: {}, failed: {} });
  const [nonce, setNonce] = useState(0);
  const handledNonce = useRef(0);
  const reads = useRef<ArtifactReads>({ heads: new Map(), pending: new Map() });
  useEffect(() => {
    const read = window.electronAPI.getPrArtifacts;
    if (!enabled || !read) return;
    let live = true;
    const user = nonce !== handledNonce.current;
    handledNonce.current = nonce;
    for (const target of signature ? signature.split('|') : []) {
      const at = target.lastIndexOf('@');
      const url = target.slice(0, at),
        headSha = target.slice(at + 1);
      if (!url || !headSha) continue;
      const id = `${key}|${url}`;
      const owed = owedArtifactRead(reads.current, id, headSha, user);
      read({ url, headSha }, owed ? { force: true, ...(owed.user ? { user: true } : {}) } : undefined).then(
        (value) => {
          settleArtifactRead(reads.current, id, owed);
          if (live)
            setState((current) => {
              const same = current.key === key;
              const failed = { ...(same ? current.failed : {}) };
              Reflect.deleteProperty(failed, url);
              return { key, values: { ...(same ? current.values : {}), [url]: value }, failed };
            });
        },
        (error: unknown) => {
          settleArtifactRead(reads.current, id, owed);
          console.warn('[artifacts] Could not read PR artifacts:', error instanceof Error ? error.message : error);
          if (live)
            setState((current) => {
              const same = current.key === key;
              return {
                key,
                values: same ? current.values : {},
                failed: { ...(same ? current.failed : {}), [url]: headSha },
              };
            });
        }
      );
    }
    return () => {
      live = false;
    };
  }, [enabled, signature, key, nonce]);
  const values: Partial<Record<string, PrArtifactsResult>> = {};
  if (state.key === key)
    for (const target of targets)
      values[target.url] = artifactsAtHead(state.values[target.url], target.headSha, state.failed[target.url]);
  return { values, refresh: () => setNonce((n) => n + 1) };
}
