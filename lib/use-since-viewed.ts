import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { inspectionFiles } from './inspection-cache';
import { isWorktreeUrl } from './local-url';
import { useFileProgress, viewedRevisionFor, progressVersion } from './file-view-progress';
import { sinceViewedKey, sinceViewedLines, type SinceViewedLines } from './since-viewed';
import type { PrFileRequest } from './pr-changes';

/**
 * "Since you viewed" lines for one file of a view (lib/since-viewed.ts), read and compared once per pair of commits.
 * A pair's result never changes, so it is kept for the session, the newest `KEPT` of them. A pair whose viewed side
 * cannot be read (the earlier revision is no longer listed, it is not text) has none: the diff then shows what it showed
 * before, the symbol-level "Changed since you viewed".
 */
const KEPT = 300;
const results = new Map<string, SinceViewedLines>();
const failed = new Set<string>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const notify = () => {
  version++;
  listeners.forEach((listener) => listener());
};
function keep(key: string, value: SinceViewedLines) {
  results.delete(key);
  results.set(key, value);
  for (const old of results.keys()) {
    if (results.size <= KEPT) break;
    results.delete(old);
  }
}
const textOf = (side: { kind: string; content?: string }) => (side.kind === 'text' ? side.content : undefined);

/** What the hook needs of the file, or nothing for a view without a PR revision to compare (a topic without source). */
export interface SinceViewedFile {
  fileKey: string;
  request?: PrFileRequest;
  /** The reader shows these lines (Diff appearance › Since you viewed) and the file is open. */
  enabled: boolean;
}

/**
 * The file's lines changed since the reader viewed it, once compared; undefined while that waits, and where there is
 * nothing to compare. Local work has none: a worktree's revisions share one key (its content is in the Viewed alias),
 * so the content the reader viewed is not kept anywhere to read.
 */
export function useSinceViewed({ fileKey, request, enabled }: SinceViewedFile): SinceViewedLines | undefined {
  // Marks change which revision the reader viewed last, and whether the file is Viewed here.
  useFileProgress();
  useSyncExternalStore(
    (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    () => version
  );
  const marks = progressVersion();
  const eligible =
    enabled && !!request && !request.comparison && !request.stackComparison && !isWorktreeUrl(request.url);
  const viewed = useMemo(() => (eligible ? viewedRevisionFor(fileKey) : undefined), [eligible, fileKey, marks]);
  const key =
    viewed && request ? sinceViewedKey(request.url, request.path, viewed.headSha, request.headSha) : undefined;
  useEffect(() => {
    if (!key || !viewed || !request || results.has(key) || failed.has(key) || pending.has(key)) return;
    pending.add(key);
    const then = { url: viewed.url, path: viewed.path, baseSha: viewed.baseSha, headSha: viewed.headSha };
    void Promise.all([inspectionFiles.readAfter(then, true), inspectionFiles.readAfter(request)])
      .then(([before, after]) => {
        const old = textOf(before),
          now = textOf(after);
        if (old === undefined || now === undefined) failed.add(key);
        else keep(key, sinceViewedLines(old, now));
      })
      .catch(() => failed.add(key))
      .finally(() => {
        pending.delete(key);
        notify();
      });
  }, [key]);
  return key ? results.get(key) : undefined;
}

/** For the browser checks and diagnostics: how many comparisons are kept, waiting, and failed. */
export const sinceViewedStats = () => ({ kept: results.size, pending: pending.size, failed: failed.size });
