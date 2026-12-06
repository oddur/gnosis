/**
 * ?github-sync&saved-view-sync: main's real GitHub sync scheduler runs in the page, behind the sync fixture's
 * subscriptions. Its reads are recorded in `window.viewSync.reads`, with `refresh` set for reads a view switch asked
 * for. The scheduler's clock moves only with `window.viewSync.advance(ms)`, never with real time: on a slow runner the
 * seconds between the startup reads and a view switch must not count toward the 30 s a row stays fresh.
 * `fresh(url)` reads one PR now, as opening it would. `window.viewSync.log` is the timeline the checks print when they
 * fail: each read and request, at the scheduler's clock (`at`) and the page's (`page`), with what a request read.
 * `refreshQueueRows` and `prOpenViewHover` calls are recorded in `window.viewSync.requests` and `.hovers`.
 * `window.viewSync.ticks` counts the scheduler's finished ticks: once it has grown by two after a request, the
 * scheduler has had its chance to read, so a read that has not come is not coming.
 */
import { createGitHubSyncService } from '../../src/github-sync-service';
import type { GitHubSyncInterest } from '../../lib/github-sync';
import type { OpenTarget } from '../../lib/pr-open-targets';
import type { QueueItem } from '../../lib/workbench';

export function installSavedViewSync(mocks: Record<string, unknown>, items: QueueItem[]) {
  // Only full GitHub revisions can be prepared; the shared fixture uses short placeholders.
  const sha = (text: string) => {
    let hex = '';
    for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16);
    return hex.padEnd(40, '0').slice(0, 40);
  };
  for (const member of items.flatMap((item) => item.subject.members)) {
    member.headSha = sha(member.headSha);
    member.baseSha = sha(member.baseSha);
  }
  const start = Date.now();
  let offset = 0;
  const now = () => start + offset;
  const reads: { urls: string[]; refresh: boolean }[] = [];
  const log: Record<string, unknown>[] = [];
  const requests: string[][] = [];
  const hovers: string[][] = [];
  const sync = createGitHubSyncService({
    now,
    account: () => 'oddur',
    enabled: () => true,
    backoff: () => undefined,
    read: (kind, targets, _priority, _followUp, refresh) => {
      if (kind === 'signals') {
        reads.push({ urls: targets.map((target) => target.url), refresh: !!refresh });
        log.push({ read: targets.map((target) => target.url), refresh: !!refresh, at: now() - start, page: Math.round(performance.now()) });
      }
      return Promise.resolve([]);
    },
    publish: () => {},
  });
  const watch = mocks.watchGitHub as (id: string, interest: GitHubSyncInterest | null) => void;
  Object.assign(mocks, {
    watchGitHub: (id: string, interest: GitHubSyncInterest | null) => {
      watch(id, interest);
      sync.observe(id, interest);
    },
    refreshQueueRows: (urls: string[]) => {
      requests.push(urls);
      // As main does: skip rows read within 30 s, and read the rest at once.
      const read = sync.refreshRows(urls, ['signals']);
      log.push({ request: urls, reads: read, at: now() - start, page: Math.round(performance.now()) });
      if (read.length) void sync.tick();
    },
    prOpenViewHover: (targets: OpenTarget[]) => {
      hovers.push(targets.map((target) => target.url));
    },
  });
  const view = { reads, requests, hovers, log, ticks: 0 };
  setInterval(() => void sync.tick().finally(() => { view.ticks++; }), 100);
  Object.assign(window, {
    viewSync: Object.assign(view, {
      advance: (ms: number) => { offset += ms; },
      fresh: (url: string) => { if (sync.refresh([url], ['signals']).length) void sync.tick(); },
    }),
  });
}
