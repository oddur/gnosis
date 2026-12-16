import { useEffect, useRef, useState } from 'react';
import type { PrArtifactsResult, PrArtifactsTarget } from './pr-artifacts';

interface ArtifactsState {
  scope: string;
  values: Partial<Record<string, PrArtifactsResult>>;
}

/**
 * The artifacts of each PR in a subject, read while Checks is open. The first read can come from the client's HTTP
 * cache; a new head (a push) or `refresh` forces a fresh read. A failed read keeps what was shown and logs: artifacts
 * are optional, so an error never takes space in Checks. A 404 (`unavailable`) hides the feature for that PR.
 */
export function usePrArtifacts(targets: readonly PrArtifactsTarget[], scope: string, enabled: boolean) {
  const signature = targets.map((t) => `${t.url}@${t.headSha}`).join('|');
  const [state, setState] = useState<ArtifactsState>({ scope, values: {} });
  const [nonce, setNonce] = useState(0);
  const lastNonce = useRef(0);
  /** The head each PR was last read at, per account and subject, so a push forces its next read. */
  const heads = useRef(new Map<string, string>());
  useEffect(() => {
    const read = window.electronAPI.getPrArtifacts;
    if (!enabled || !read) return;
    let live = true;
    const refreshed = nonce !== lastNonce.current;
    lastNonce.current = nonce;
    for (const target of signature ? signature.split('|') : []) {
      const at = target.lastIndexOf('@');
      const url = target.slice(0, at),
        headSha = target.slice(at + 1);
      if (!url || !headSha) continue;
      const key = `${scope}|${url}`,
        previous = heads.current.get(key);
      const force = refreshed || (previous !== undefined && previous !== headSha);
      heads.current.set(key, headSha);
      read({ url, headSha }, force ? { force } : undefined).then(
        (value) => {
          if (live)
            setState((current) => ({
              scope,
              values: { ...(current.scope === scope ? current.values : {}), [url]: value },
            }));
        },
        (error: unknown) => {
          console.warn('[artifacts] Could not read PR artifacts:', error instanceof Error ? error.message : error);
        }
      );
    }
    return () => {
      live = false;
    };
  }, [enabled, signature, scope, nonce]);
  return {
    values: state.scope === scope ? state.values : {},
    refresh: () => setNonce((n) => n + 1),
  };
}
