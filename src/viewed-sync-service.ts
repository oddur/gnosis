import { createHash } from 'node:crypto';
import type { Octokit } from '@octokit/rest';
import type { StateStorage } from './app-data-store';
import { aliasedGraphql } from '../lib/github-graphql-batch';
import { withGitHubPriority } from '../lib/github-scheduler';
import {
  VIEWED_HEAD_QUERY,
  VIEWED_READ_PAGES,
  VIEWED_READ_QUERY,
  ViewedPrGoneError,
  isViewedPrGone,
  parseViewedPage,
  viewedMutation,
  type ViewedReadPage,
  VIEWED_ECHO_MS,
  VIEWED_WRITE_DEBOUNCE_MS,
  isViewedAccessError,
  nextBackoffMs,
  readIntervalMs,
  step,
  writeBatches,
  type AgreedViewed,
  type GitHubViewedState,
  type ViewedPull,
  type ViewedReport,
  type ViewedSyncStatus,
  type ViewedWrite,
} from '../lib/viewed-sync';

/**
 * "Sync Viewed with GitHub" in main (lib/viewed-sync.ts has the rules). The renderer owns Gnosis's Viewed marks and
 * reports what it shows for a PR at its head; this service reads GitHub's Viewed states, decides each file with
 * `step`, writes GitHub's side in batches, and asks the renderer to set Gnosis's side. It keeps, per viewer and PR,
 * the last state both sides agreed on.
 *
 * - Reads happen when the reader opens or refreshes a PR, at most every 10 s per 100 files.
 * - Writes wait 1 s for more, then go out as aliased mutations, at most 40 per request, after a check that the PR's
 *   head is still the one Gnosis shows. A PR whose head on GitHub differs from the one Gnosis shows is not synced.
 * - For 30 s after a write, a read that disagrees with it for that path is ignored.
 * - An error or a rate limit stops reads and writes for 1 minute, doubling up to 5.
 * - A refusal for lack of access stops writes for that repository and reports it; reads go on.
 *
 * Nothing here changes Gnosis's marks on its own: an error leaves them as they are, and a pull is applied by the
 * renderer only when the file still shows the same change. The agreement moves only when both sides read the same,
 * or once GitHub accepted a write.
 */

export interface ViewedSyncTarget {
  owner: string;
  repo: string;
  number: number;
}
export interface ViewedRemote {
  id: string;
  headSha: string;
  files: Map<string, GitHubViewedState>;
}
export interface ViewedSyncGitHub {
  /** Every page of the PR's files with the viewer's Viewed states. */
  read(target: ViewedSyncTarget): Promise<ViewedRemote>;
  /** The PR's head now. */
  head(target: ViewedSyncTarget): Promise<string>;
  /**
   * One request with at most 40 writes. Returns the paths GitHub accepted and the ones it refused, with why; throws
   * when the whole request failed.
   */
  write(pullRequestId: string, writes: readonly ViewedWrite[]): Promise<{ accepted: string[]; refused: { path: string; error: unknown }[] }>;
}

/** The agreed states of one PR, by path: `[viewed, key hash]`. */
interface AgreedEntry {
  at: number;
  files: Record<string, [0 | 1, string]>;
}
/** How many PRs' agreements are kept per viewer: the least recently synced go first. */
export const VIEWED_SYNC_MAX_PRS = 300;
/** How many PRs the service follows at once: the least recently reported go first. */
const MAX_FOLLOWED = 30;

export const viewedSyncName = (viewer: string) =>
  `viewed-sync:${createHash('sha256').update(viewer.toLowerCase()).digest('hex')}`;
/** Change keys are long JSON: the agreement keeps a short hash, compared for equality only. */
const keyHash = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 20);

export function parseTarget(url: string): ViewedSyncTarget | undefined {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(url);
  return match ? { owner: match[1], repo: match[2], number: Number(match[3]) } : undefined;
}

interface Followed {
  url: string;
  target: ViewedSyncTarget;
  report: ViewedReport;
  /** Each file's change key hash, by path, for the report. */
  hashes: Map<string, string>;
  remote?: ViewedRemote;
  lastReadAt?: number;
  readTimer?: ReturnType<typeof setTimeout>;
  reading?: boolean;
  readAgain?: boolean;
  /** What a write set, by path, and until when a disagreeing read is ignored. */
  echoes: Map<string, { viewed: boolean; until: number }>;
  /** Paths with a write GitHub has not answered yet: decided again once it has, never agreed before. */
  inFlight: Set<string>;
}

export function createViewedSyncService({
  github,
  viewer,
  storage,
  enabled,
  pull,
  status,
  now = Date.now,
}: {
  /** The signed-in client, or undefined when signed out. */
  github: () => ViewedSyncGitHub | undefined;
  /** The signed-in login. Agreements are kept per viewer. */
  viewer: () => string | null | undefined;
  storage: StateStorage;
  /** Settings › Review › "Sync Viewed with GitHub". */
  enabled: () => boolean;
  /** Asks the renderer to set these marks. */
  pull: (pull: ViewedPull) => void;
  /** Tells the renderer the sync's state changed. */
  status: (status: ViewedSyncStatus) => void;
  now?: () => number;
}) {
  let account: string | undefined;
  const followed = new Map<string, Followed>();
  const agreed = new Map<string, AgreedEntry>();
  let agreedLoaded = false;
  const needsAccess = new Set<string>();
  let backoffMs: number | undefined;
  let backoffUntil = 0;
  let backoffTimer: ReturnType<typeof setTimeout> | undefined;
  let writeTimer: ReturnType<typeof setTimeout> | undefined;
  let writing = false;
  const dirty = new Set<string>();
  /**
   * Reports that came while the sync could not run (signed out, no login yet, the setting off), and the PRs followed
   * when it stopped, by PR. The renderer sends a PR again only when its marks change, so these are replayed once the
   * sync runs: restored tabs and a setting turned back on sync without a new visit.
   */
  const waiting = new Map<string, ViewedReport>();

  const later = (run: () => void, ms: number) => {
    const handle = setTimeout(run, Math.max(0, ms));
    (handle as { unref?: () => void }).unref?.();
    return handle;
  };
  const currentStatus = (): ViewedSyncStatus => ({
    needsAccess: [...needsAccess].sort(),
    ...(backoffUntil > now() ? { backoffUntil } : {}),
  });
  const repoOf = (target: ViewedSyncTarget) => `${target.owner}/${target.repo}`.toLowerCase();

  function reset() {
    const announce = needsAccess.size > 0 || backoffMs !== undefined;
    for (const state of followed.values()) {
      if (state.readTimer) clearTimeout(state.readTimer);
      keepWaiting({ ...state.report, view: true });
    }
    followed.clear();
    agreed.clear();
    agreedLoaded = false;
    dirty.clear();
    if (writeTimer) clearTimeout(writeTimer);
    writeTimer = undefined;
    if (backoffTimer) clearTimeout(backoffTimer);
    backoffTimer = undefined;
    needsAccess.clear();
    backoffMs = undefined;
    backoffUntil = 0;
    // A note about refused repositories or a back-off must not outlive the sync that set it.
    if (announce) status(currentStatus());
  }
  function keepWaiting(report: ViewedReport) {
    const view = report.view || waiting.get(report.url)?.view;
    waiting.delete(report.url);
    waiting.set(report.url, { ...report, view });
    for (const oldest of [...waiting.keys()].slice(0, Math.max(0, waiting.size - MAX_FOLLOWED))) waiting.delete(oldest);
  }
  /** The viewer now, resetting everything when it changed; undefined when signed out or the sync is off. */
  function active(): string | undefined {
    const login = enabled() ? viewer()?.toLowerCase() : undefined;
    if (login !== account) {
      reset();
      account = login;
      if (login) {
        const replay = [...waiting.values()];
        waiting.clear();
        for (const report of replay) follow(login, report);
      }
    }
    return login;
  }

  function loadAgreed(login: string) {
    if (agreedLoaded) return;
    agreedLoaded = true;
    try {
      const saved = storage.read(viewedSyncName(login)) as { entries?: Record<string, unknown> } | null | undefined;
      for (const [url, value] of Object.entries(saved?.entries ?? {})) {
        const entry = value as Partial<AgreedEntry> | null;
        if (!entry || typeof entry.at !== 'number' || !entry.files || typeof entry.files !== 'object') continue;
        const files: AgreedEntry['files'] = {};
        for (const [path, pair] of Object.entries(entry.files))
          if (Array.isArray(pair) && (pair[0] === 0 || pair[0] === 1) && typeof pair[1] === 'string') files[path] = [pair[0], pair[1]];
        agreed.set(url, { at: entry.at, files });
      }
    } catch {
      /* Nothing agreed yet: the first sync lets a Viewed side win, never an unmark. */
    }
  }
  function agreedFor(url: string, path: string): AgreedViewed | undefined {
    const pair = agreed.get(url)?.files[path];
    // Kept as a hash: `step` compares it with the report's key, hashed the same way.
    return pair ? { viewed: pair[0] === 1, key: pair[1] } : undefined;
  }
  function saveAgreed(login: string, url: string, changes: Map<string, AgreedViewed>) {
    if (!changes.size) return;
    const entry = agreed.get(url) ?? { at: 0, files: {} };
    const files = { ...entry.files };
    for (const [path, value] of changes) files[path] = [value.viewed ? 1 : 0, value.key];
    const next = { at: now(), files };
    agreed.delete(url);
    agreed.set(url, next);
    const remove: string[] = [];
    while (agreed.size > VIEWED_SYNC_MAX_PRS) {
      const oldest = [...agreed].sort((a, b) => a[1].at - b[1].at)[0][0];
      agreed.delete(oldest);
      remove.push(oldest);
    }
    try {
      storage.patch(viewedSyncName(login), { put: { [url]: next }, remove });
    } catch {
      /* Kept for this session; the next agreement saves it again. */
    }
  }

  function echoFiltered(state: Followed, path: string): GitHubViewedState | undefined {
    const remote = state.remote?.files.get(path);
    const echo = state.echoes.get(path);
    if (!echo) return remote;
    if (echo.until <= now()) {
      state.echoes.delete(path);
      return remote;
    }
    return (remote === 'VIEWED') === echo.viewed ? remote : undefined;
  }
  /** Whether Gnosis shows the head GitHub has: the only time a PR syncs. */
  const inStep = (state: Followed) => !!state.remote && state.remote.headSha === state.report.headSha;

  /** Decides each file; saves agreements; sends pulls when `pulls`; returns the writes due. */
  function decide(login: string, state: Followed, pulls: boolean): ViewedWrite[] {
    if (!inStep(state)) return [];
    const writes: ViewedWrite[] = [];
    const pulled: ViewedPull['files'] = [];
    const agreements = new Map<string, AgreedViewed>();
    for (const file of state.report.files) {
      if (state.inFlight.has(file.path)) continue;
      const key = state.hashes.get(file.path) ?? '';
      const result = step({ local: file.viewed, github: echoFiltered(state, file.path), agreed: agreedFor(state.url, file.path), key });
      if (result.agreed) {
        const before = agreed.get(state.url)?.files[file.path];
        if (!before || before[0] !== (result.agreed.viewed ? 1 : 0) || before[1] !== key) agreements.set(file.path, result.agreed);
      }
      if (result.action === 'mark' || result.action === 'unmark') writes.push({ path: file.path, viewed: result.action === 'mark' });
      else if (pulls && (result.action === 'pull-mark' || result.action === 'pull-unmark'))
        pulled.push({ path: file.path, key: file.key, viewed: result.action === 'pull-mark' });
    }
    saveAgreed(login, state.url, agreements);
    if (pulled.length) pull({ url: state.url, headSha: state.report.headSha, files: pulled });
    return writes;
  }

  function backOff() {
    backoffMs = nextBackoffMs(backoffMs);
    backoffUntil = now() + backoffMs;
    if (backoffTimer) clearTimeout(backoffTimer);
    backoffTimer = later(() => {
      backoffTimer = undefined;
      status(currentStatus());
      // Retry what waited: pending writes, and reads asked for during the back-off.
      if (dirty.size) scheduleWrite(0);
      for (const state of followed.values()) if (state.readAgain && !state.readTimer && !state.reading) requestRead(state);
    }, backoffMs);
    status(currentStatus());
  }
  function recovered() {
    if (backoffMs === undefined) return;
    backoffMs = undefined;
    backoffUntil = 0;
    status(currentStatus());
  }

  function requestRead(state: Followed) {
    if (state.reading) {
      state.readAgain = true;
      return;
    }
    if (state.readTimer) return;
    const at = Math.max(backoffUntil, (state.lastReadAt ?? -Infinity) + readIntervalMs(state.report.files.length));
    if (backoffUntil > now()) {
      // Read once the back-off ends. backOff's timer asks again, but it may fire a moment early, so this asks too.
      state.readAgain = true;
      state.readTimer = later(() => {
        state.readTimer = undefined;
        requestRead(state);
      }, Math.max(1_000, backoffUntil - now()));
      return;
    }
    if (at > now()) {
      state.readTimer = later(() => {
        state.readTimer = undefined;
        requestRead(state);
      }, at - now());
      return;
    }
    void read(state);
  }
  async function read(state: Followed) {
    const login = active();
    const client = github();
    if (!login || !client || followed.get(state.url) !== state) return;
    state.reading = true;
    state.readAgain = false;
    state.lastReadAt = now();
    try {
      const remote = await client.read(state.target);
      if (active() !== login || followed.get(state.url) !== state) return;
      state.remote = remote;
      recovered();
      if (decide(login, state, true).length) markDirty(state.url);
    } catch (error) {
      // Gnosis's marks stay as they are.
      if (active() !== login) return;
      if (isViewedAccessError(error) || isViewedPrGone(error)) {
        // This PR alone: it stops being followed (a new visit tries once more), and the rest sync on.
        unfollow(state);
        if (isViewedAccessError(error)) {
          needsAccess.add(repoOf(state.target));
          status(currentStatus());
        }
        return;
      }
      // A rate limit or a passing error: everything waits, then reads again.
      state.readAgain = true;
      backOff();
    } finally {
      state.reading = false;
      if (state.readAgain && backoffUntil <= now()) requestRead(state);
    }
  }

  function markDirty(url: string) {
    dirty.add(url);
    scheduleWrite(VIEWED_WRITE_DEBOUNCE_MS);
  }
  function scheduleWrite(ms: number) {
    if (writeTimer) clearTimeout(writeTimer);
    writeTimer = later(() => {
      writeTimer = undefined;
      void flush();
    }, Math.max(ms, backoffUntil - now()));
  }
  async function flush() {
    // A flush in progress picks up what is dirty when it ends.
    if (writing) return;
    const login = active();
    const client = github();
    if (!login || !client) return;
    if (backoffUntil > now()) {
      scheduleWrite(0);
      return;
    }
    writing = true;
    let current: Followed | undefined;
    try {
      for (const url of [...dirty]) {
        dirty.delete(url);
        current = undefined;
        const state = followed.get(url);
        if (!state || needsAccess.has(repoOf(state.target))) continue;
        current = state;
        let writes = decide(login, state, false);
        if (!writes.length) continue;
        // GitHub may have moved past what Gnosis shows since the last read: a write then would mark lines unseen.
        const head = await client.head(state.target);
        if (active() !== login) return;
        if (head !== state.report.headSha) {
          if (state.remote) state.remote = { ...state.remote, headSha: head };
          continue;
        }
        // Decided again: the reader may have changed marks while the head was checked.
        writes = decide(login, state, false);
        const remote = state.remote;
        const hashes = state.hashes;
        if (!remote) continue;
        for (const batch of writeBatches(writes)) {
          for (const write of batch) state.inFlight.add(write.path);
          const result = await client.write(remote.id, batch).finally(() => {
            for (const write of batch) state.inFlight.delete(write.path);
          });
          if (active() !== login || followed.get(url) !== state) return;
          const accepted = new Map<string, AgreedViewed>();
          for (const path of result.accepted) {
            const write = batch.find((item) => item.path === path);
            if (!write) continue;
            accepted.set(path, { viewed: write.viewed, key: hashes.get(path) ?? '' });
            state.echoes.set(path, { viewed: write.viewed, until: now() + VIEWED_ECHO_MS });
            remote.files.set(path, write.viewed ? 'VIEWED' : 'UNVIEWED');
          }
          saveAgreed(login, url, accepted);
          if (result.refused.some((item) => isViewedAccessError(item.error))) {
            needsAccess.add(repoOf(state.target));
            status(currentStatus());
            break;
          }
          if (result.refused.length) throw result.refused[0].error;
          // A mark the reader changed while GitHub answered is decided again against what was just written.
          if (decide(login, state, false).length) markDirty(url);
        }
      }
      recovered();
    } catch (error) {
      if (active() !== login) return;
      if (current && isViewedPrGone(error)) {
        unfollow(current);
      } else if (current && isViewedAccessError(error)) {
        // The request named no path: every write of this repository is refused alike.
        needsAccess.add(repoOf(current.target));
        status(currentStatus());
      } else {
        // Written again once the back-off ends; the agreement did not move, so the same writes are decided.
        if (current) dirty.add(current.url);
        backOff();
      }
    } finally {
      writing = false;
      // Changes made while this ran, or PRs left after a refusal, go next (after any back-off).
      if (dirty.size && !writeTimer) scheduleWrite(VIEWED_WRITE_DEBOUNCE_MS);
    }
  }


  function unfollow(state: Followed) {
    if (state.readTimer) clearTimeout(state.readTimer);
    if (followed.get(state.url) === state) followed.delete(state.url);
    dirty.delete(state.url);
  }
  function follow(login: string, report: ViewedReport) {
    const target = parseTarget(report.url);
    if (!target) return;
    loadAgreed(login);
    const known = followed.get(report.url);
    const state: Followed = known ?? { url: report.url, target, report, hashes: new Map(), echoes: new Map(), inFlight: new Set() };
    state.report = report;
    state.hashes = new Map(report.files.map((file) => [file.path, keyHash(file.key)]));
    followed.delete(report.url);
    followed.set(report.url, state);
    for (const [oldest, value] of [...followed].slice(0, Math.max(0, followed.size - MAX_FOLLOWED))) {
      if (value.readTimer) clearTimeout(value.readTimer);
      followed.delete(oldest);
      dirty.delete(oldest);
    }
    if (report.view) requestRead(state);
    if (decide(login, state, false).length) markDirty(report.url);
  }

  return {
    /** What Gnosis shows for a PR at its head. `view`: the reader opened or refreshed it, so GitHub is read again. */
    report(report: ViewedReport) {
      const login = active();
      if (!parseTarget(report.url)) return;
      if (!login) keepWaiting(report);
      else follow(login, report);
    },
    status: currentStatus,
    /** The sign-in changed (new scopes, maybe): repositories refused before are tried again. */
    accessChanged() {
      if (!needsAccess.size) return;
      needsAccess.clear();
      status(currentStatus());
      for (const url of followed.keys()) dirty.add(url);
      if (dirty.size) scheduleWrite(VIEWED_WRITE_DEBOUNCE_MS);
    },
    /** The setting or the sign-in changed: off or signed out drops everything followed. */
    settingsChanged() {
      active();
    },
    dispose: reset,
  };
}
export type ViewedSyncService = ReturnType<typeof createViewedSyncService>;

/** GitHub for the sync, through the signed-in client: reads as background work, paced with the app's other reads. */
export function createViewedSyncGitHub(client: Octokit): ViewedSyncGitHub {
  return {
    read: (target) =>
      withGitHubPriority('background', async () => {
        const files = new Map<string, GitHubViewedState>();
        let after: string | undefined;
        let first: ViewedReadPage | undefined;
        for (let page = 0; page < VIEWED_READ_PAGES; page++) {
          const data = await client.graphql(VIEWED_READ_QUERY, { owner: target.owner, name: target.repo, number: target.number, after });
          const parsed = parseViewedPage(data);
          if (!parsed) throw new ViewedPrGoneError();
          // A page from another head would mix two revisions: the read is thrown away and the sync waits.
          if (first && parsed.headSha !== first.headSha) throw new Error('The PR changed while its Viewed files were read.');
          first ??= parsed;
          for (const file of parsed.files) files.set(file.path, file.state);
          after = parsed.next;
          if (!after) break;
        }
        if (!first) throw new ViewedPrGoneError();
        return { id: first.id, headSha: first.headSha, files };
      }),
    head: (target) =>
      withGitHubPriority('background', async () => {
        const data = await client.graphql<{ repository?: { pullRequest?: { headRefOid?: string } } }>(VIEWED_HEAD_QUERY, {
          owner: target.owner,
          name: target.repo,
          number: target.number,
        });
        const head = data.repository?.pullRequest?.headRefOid;
        if (typeof head !== 'string') throw new ViewedPrGoneError('GitHub did not say this PR’s head.');
        return head;
      }),
    async write(pullRequestId, writes) {
      const { query, variables } = viewedMutation(writes);
      const answer = await aliasedGraphql<Record<string, unknown>>(client, query, { pr: pullRequestId, ...variables });
      const accepted: string[] = [];
      const refused: { path: string; error: unknown }[] = [];
      writes.forEach((write, i) => {
        if (!answer.failed(`w${i}`) && answer.data[`w${i}`]) accepted.push(write.path);
        else refused.push({ path: write.path, error: answer.error(`w${i}`) ?? new Error('GitHub did not accept this Viewed change.') });
      });
      return { accepted, refused };
    },
  };
}
