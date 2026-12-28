import { changeContentKey, fileRevisionKey, type PrChanges } from './pr-changes';
import { isFileViewed, markFilesViewed, onChangesRegistered, subscribeProgress, viewedMarksLoaded } from './file-view-progress';
import type { ViewedPull, ViewedReport } from './viewed-sync';

/**
 * The renderer's side of "Sync Viewed with GitHub" (lib/viewed-sync.ts, src/viewed-sync-service.ts). Gnosis's Viewed
 * marks live here, so this reports them to main for each PR the reader opened, at the head it shows, and sets the
 * marks main says GitHub changed. Only a PR's whole change at a head reports: a commit or stack comparison, or a
 * worktree, never does, since GitHub's Viewed box is for the PR's head.
 */

type Api = {
  reportViewed?: (report: ViewedReport) => void;
  onViewedPull?: (callback: (pull: ViewedPull) => void) => () => void;
};
/** How many PRs report at once: the ones opened last. */
const MAX_FOLLOWED = 10;
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;
const SHA = /^[0-9a-f]{40}$/;

/** Whether a snapshot is a PR's whole change at its head, the only kind that syncs. */
export const syncsViewed = (snapshot: PrChanges) =>
  PR_URL.test(snapshot.url) && SHA.test(snapshot.metadata.headSha) && !snapshot.comparison && !snapshot.stackComparison;

/** What Gnosis shows for a snapshot's files: each one's change and whether its file mark is set. */
export function viewedReport(snapshot: PrChanges, view: boolean, viewed: (key: string) => boolean = isFileViewed): ViewedReport {
  const { url, metadata } = snapshot;
  return {
    url,
    baseSha: metadata.baseSha,
    headSha: metadata.headSha,
    view,
    files: snapshot.files.map((file) => ({
      path: file.path,
      key: changeContentKey(url, file.path, file.changeId),
      viewed: viewed(fileRevisionKey(url, file.path, metadata.baseSha, metadata.headSha)),
    })),
  };
}

/**
 * The revision keys to mark and unmark for a pull: only files of the snapshot shown at the pull's head whose change is
 * still the one main decided for. Anything else is left alone; main decides again from the next report.
 */
export function pullMarks(snapshot: PrChanges | undefined, pull: ViewedPull): { mark: string[]; unmark: string[] } {
  const mark: string[] = [];
  const unmark: string[] = [];
  if (!snapshot || snapshot.url !== pull.url || snapshot.metadata.headSha !== pull.headSha || !syncsViewed(snapshot))
    return { mark, unmark };
  const files = new Map(snapshot.files.map((file) => [file.path, file]));
  for (const change of pull.files) {
    const file = files.get(change.path);
    if (!file || changeContentKey(pull.url, file.path, file.changeId) !== change.key) continue;
    const key = fileRevisionKey(pull.url, file.path, snapshot.metadata.baseSha, snapshot.metadata.headSha);
    (change.viewed ? mark : unmark).push(key);
  }
  return { mark, unmark };
}

/**
 * Starts the sync's renderer side: reports each PR snapshot as it registers, again after Viewed marks change, and sets
 * marks main pulls from GitHub. Returns a stop.
 */
export function startViewedSync(
  api: Api | undefined = typeof window === 'undefined' ? undefined : (window as unknown as { electronAPI?: Api }).electronAPI
) {
  const report = api?.reportViewed;
  if (!report) return () => {};
  const snapshots = new Map<string, PrChanges>();
  /** What was last reported per PR, so an unchanged PR sends nothing when another PR's marks change. */
  const sent = new Map<string, string>();
  const send = (snapshot: PrChanges, view: boolean) => {
    // Saved marks that failed to load read as "not Viewed": reported, they would unmark GitHub.
    if (!viewedMarksLoaded()) return;
    const value = viewedReport(snapshot, view);
    const signature = JSON.stringify([value.headSha, value.files.map((file) => [file.key, file.viewed])]);
    if (!view && sent.get(value.url) === signature) return;
    sent.set(value.url, signature);
    report(value);
  };
  let queued = false;
  const stops = [
    onChangesRegistered((snapshot) => {
      if (!syncsViewed(snapshot)) return;
      snapshots.delete(snapshot.url);
      snapshots.set(snapshot.url, snapshot);
      for (const oldest of [...snapshots.keys()].slice(0, Math.max(0, snapshots.size - MAX_FOLLOWED))) {
        snapshots.delete(oldest);
        sent.delete(oldest);
      }
      send(snapshot, true);
    }),
    subscribeProgress(() => {
      // Marks change in runs (a folder, a section): one report per PR for the run.
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        for (const snapshot of snapshots.values()) send(snapshot, false);
      });
    }),
    api.onViewedPull?.((pull) => {
      const { mark, unmark } = pullMarks(snapshots.get(pull.url), pull);
      if (mark.length) void markFilesViewed(mark, true);
      if (unmark.length) void markFilesViewed(unmark, false);
    }),
  ];
  // Previews and fixtures may answer any call with a promise: only a function is a stop.
  return () => stops.forEach((stop) => typeof stop === 'function' && stop());
}
