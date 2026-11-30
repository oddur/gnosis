import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { inspectionFiles } from './inspection-cache';
import { isWorktreeUrl } from './local-url';
import { localRevisionSha, onLocalViewed, readLocalViewed } from './local-viewed';
import { useFileProgress, viewedRevisionFor, progressVersion } from './file-view-progress';
import { definiteFailure, sinceViewedKey, sinceViewedLines, trimKept, type SinceViewedLines } from './since-viewed';
import type { PrFileRequest } from './pr-changes';

/**
 * "Since you viewed" lines for one file of a view (lib/since-viewed.ts), read and compared once per pair of commits.
 * A pair's result never changes, so it is kept for the session, the newest `KEPT` of them; a pair a mounted diff shows
 * is never dropped. A pair whose side cannot be read for good (it is not text, or its revision is no longer listed) has
 * none: the diff then shows what it showed before, the symbol-level "Changed since you viewed". A read that failed for
 * another reason (offline, a rate limit) is tried again on a later render, after `RETRY_MS`.
 */
const KEPT = 300;
const RETRY_MS = 30_000;
const results = new Map<string, SinceViewedLines>();
const failed = new Set<string>();
/** Pairs whose last read failed for a reason that can pass, with when. */
const transient = new Map<string, number>();
/** How many mounted diffs show each pair. */
const inUse = new Map<string, number>();

const pending = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const notify = () => {
  version++;
  listeners.forEach((listener) => listener());
};
// A worktree's viewed versions land from main after its files show (lib/local-viewed.ts).
if (typeof window !== 'undefined') onLocalViewed(notify);
function keep(key: string, value: SinceViewedLines) {
  results.delete(key);
  results.set(key, value);
  trimKept(results, KEPT, inUse);
}
const textOf = (side: { kind: string; content?: string }) => (side.kind === 'text' ? side.content : undefined);

/** What the hook needs of the file, or nothing for a view without a PR revision to compare (a topic without source). */
export interface SinceViewedFile {
  fileKey: string;
  request?: PrFileRequest;
  /** The reader shows these lines (Diff appearance › Since you viewed) and the file is open. */
  enabled: boolean;
}
/** A worktree file shown at a version other than the one on disk now (an explanation written before an edit). */
const MOVED: SinceViewedLines = { kind: 'moved' };

/**
 * The file's lines changed since the reader viewed it, once compared; undefined while that waits, and where there is
 * nothing to compare. A worktree file compares the version the reader viewed, kept by its blob SHA in the app's
 * storage (lib/local-viewed.ts), with the bytes its request pins (`expectedBlobSha`: the listing's in Changes, the
 * explained bytes in an explanation's diff). A worktree read without a pin has nothing to compare, since its revision key stays when the
 * file changes. Pinned to bytes no longer on disk (the file changed since the explanation), it compares nothing and
 * says so (`moved`): Changes shows the lines for the bytes on disk.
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
  const worktree = !!request && isWorktreeUrl(request.url);
  const pinned = worktree ? request.expectedBlobSha : undefined;
  const eligible = enabled && !!request && !request.comparison && !request.stackComparison && (!worktree || !!pinned);
  const viewed = useMemo(
    () => (eligible ? viewedRevisionFor(fileKey) : undefined),
    [eligible, fileKey, marks, version]
  );
  // A worktree's two ends are blobs: the version viewed and the bytes shown.
  const key =
    viewed && request
      ? worktree
        ? viewed.sha && sinceViewedKey(request.url, request.path, `blob:${viewed.sha}`, `blob:${pinned}`)
        : sinceViewedKey(request.url, request.path, viewed.headSha, request.headSha)
      : undefined;
  // The bytes this diff shows are not the listing's now: nothing to compare them with on disk.
  const moved = worktree && !!viewed && !!pinned && pinned !== localRevisionSha(fileKey);
  // Pinned while this diff shows it.
  useEffect(() => {
    if (!key) return;
    inUse.set(key, (inUse.get(key) ?? 0) + 1);
    return () => {
      const count = (inUse.get(key) ?? 1) - 1;
      if (count > 0) inUse.set(key, count);
      else inUse.delete(key);
    };
  }, [key]);
  // After each render: a pair not compared yet, or whose last read failed a while ago, is read.
  useEffect(() => {
    if (moved || !key || !viewed || !request || results.has(key) || failed.has(key) || pending.has(key)) return;
    const tried = transient.get(key);
    if (tried !== undefined && Date.now() - tried < RETRY_MS) return;
    transient.delete(key);
    pending.add(key);
    const then = { url: viewed.url, path: viewed.path, baseSha: viewed.baseSha, headSha: viewed.headSha };
    const sha = viewed.sha;
    const before = sha
      ? readLocalViewed(sha).then((text): { kind: string; content?: string } =>
          text === undefined ? { kind: 'absent' } : { kind: 'text', content: text }
        )
      : inspectionFiles.readAfter(then, true);
    void Promise.all([before, inspectionFiles.readAfter(request)])
      .then(([before, after]) => {
        const old = textOf(before),
          now = textOf(after);
        if (old === undefined || now === undefined) failed.add(key);
        else keep(key, sinceViewedLines(old, now));
      })
      .catch((error: unknown) => {
        if (definiteFailure(error)) failed.add(key);
        else transient.set(key, Date.now());
      })
      .finally(() => {
        pending.delete(key);
        notify();
      });
  });
  if (moved) return MOVED;
  return key ? results.get(key) : undefined;
}

/** For the browser checks and diagnostics: how many comparisons are kept, waiting, and failed. */
export const sinceViewedStats = () => ({
  kept: results.size,
  pending: pending.size,
  failed: failed.size,
  retrying: transient.size,
  inUse: inUse.size,
});
