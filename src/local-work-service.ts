import fs from 'node:fs/promises';
import path from 'node:path';
import type { LocalCloneEntry } from '../lib/local-clone';
import {
  lastActivity,
  parseBranchPrs,
  parseLeftRight,
  statusPaths,
  parseStatus,
  parseWorktreeList,
  type LocalWorkRefreshReason,
  type LocalWorkRepo,
  type LocalWorkSnapshot,
  type LocalWorktree,
} from '../lib/local-work';
import { createLimiter, runLocalGit, type LocalGitRunner } from '../lib/local-work-git';
import { canonicalFolder } from '../lib/canonical-path';

/**
 * Local work discovery (docs/local-work.md): for each linked clone, its worktrees and their status. No file watching.
 * A pass runs on app focus, when the sidebar section opens, every 60 s while it is shown (the renderer asks), on the
 * reader's Refresh, and when the linked clones change.
 *
 * - Coalesced: one pass at a time. A request during a pass queues one more pass, shared by every request that arrives
 *   until it starts; a poll during a pass is dropped.
 * - Cheap: per worktree one `git status --porcelain=v2 -b` (untracked folders collapsed, no optional locks) and one
 *   `git rev-list --count` against the base, at most `concurrency` Git processes at once, each with a timeout.
 *   Activity (for the sidebar's order) adds one `git show -s` per new HEAD, the index's mtime and the mtimes of at
 *   most 50 paths status listed, without walking the tree. Per repository, one `git check-ignore --stdin -z` marks
 *   worktrees whose folder the main clone ignores.
 * - The default branch is fetched on the reader's Refresh, and on open or focus at most every `fetchIntervalMs`,
 *   after the statuses are shown: the list never waits on the network.
 * - Cancellation: `dispose` stops the pass in progress; a clone unlinked during a pass is left out of its result.
 */
export interface LocalWorkServiceOptions {
  clones: () => LocalCloneEntry[];
  onChange?: (snapshot: LocalWorkSnapshot) => void;
  git?: LocalGitRunner;
  concurrency?: number;
  timeoutMs?: number;
  fetchTimeoutMs?: number;
  fetchIntervalMs?: number;
  /** Focus refreshes closer together than this are dropped. */
  focusGapMs?: number;
  now?: () => number;
}

/** The one form a worktree's folder takes in Local work: `path.resolve` of the path Git lists. */
export const canonicalPath = (folder: string, impl: Pick<typeof path, 'resolve'> = path) =>
  // The app's own form resolves symlinks and Windows 8.3 short names too (lib/canonical-path.ts); another path module
  // (tests of the other platform's spelling) only resolves.
  impl === path ? canonicalFolder(folder) : impl.resolve(folder);

export function createLocalWorkService(options: LocalWorkServiceOptions) {
  const git = options.git ?? runLocalGit;
  const now = options.now ?? Date.now;
  const timeout = options.timeoutMs ?? 15_000;
  const fetchTimeout = options.fetchTimeoutMs ?? 30_000;
  const fetchInterval = options.fetchIntervalMs ?? 10 * 60_000;
  const focusGap = options.focusGapMs ?? 5_000;
  const limit = createLimiter(options.concurrency ?? 4);
  let snapshot: LocalWorkSnapshot = { repos: [], refreshing: false };
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  let queuedFetch = false;
  // One controller for the service's life: dispose aborts it for good, so queued work never starts afterwards.
  const controller = new AbortController();
  let disposed = false;
  let lastStart = -Infinity;
  const fetchedAt = new Map<string, number>();
  /** Default branch per clone path, found once per session (and again on the reader's Refresh). */
  const defaults = new Map<string, string | null>();
  /** Passes started, for tests and diagnostics. */
  let passes = 0;

  const publish = (next: LocalWorkSnapshot) => {
    if (disposed) return;
    snapshot = next;
    options.onChange?.(snapshot);
  };
  const run = (
    cwd: string,
    args: string[],
    extra: { timeout?: number; batchSsh?: { sshCommand?: string }; input?: string; okCodes?: number[] } = {}
  ) =>
    limit(() => {
      controller.signal.throwIfAborted();
      return git(cwd, args, {
        timeout: extra.timeout ?? timeout,
        signal: controller.signal,
        ...(extra.batchSsh ? { batchSsh: extra.batchSsh } : {}),
        ...(extra.input !== undefined ? { input: extra.input } : {}),
        ...(extra.okCodes ? { okCodes: extra.okCodes } : {}),
      });
    });
  /** Committer time (ms) of each HEAD read so far: a commit's date never changes. */
  const commitTimes = new Map<string, number>();
  async function commitTime(cwd: string, head: string | undefined) {
    if (!head) return undefined;
    if (!commitTimes.has(head)) {
      const seconds = Number(
        await run(cwd, ['show', '-s', '--no-show-signature', '--format=%ct', head])
          .then((out) => out.trim())
          .catch(() => '')
      );
      if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
      commitTimes.set(head, seconds * 1000);
    }
    return commitTimes.get(head);
  }
  const mtime = (file: string) =>
    fs.lstat(file).then(
      (stat) => stat.mtimeMs,
      () => undefined
    );
  /** A worktree's index file: `.git/index` in the clone, or `<gitdir>/index` where a linked worktree's `.git` points. */
  async function indexTime(folder: string) {
    const dotGit = path.join(folder, '.git');
    const pointer = await fs.readFile(dotGit, 'utf8').catch(() => undefined);
    const gitdir = pointer?.startsWith('gitdir: ') ? path.resolve(folder, pointer.slice(8).trim()) : dotGit;
    return mtime(path.join(gitdir, 'index'));
  }
  /**
   * Worktrees whose folder is inside the clone and ignored there. One `git check-ignore --stdin -z` per repository;
   * folders outside the clone cannot be ignored by it. A failed check marks nothing.
   */
  async function markIgnored(clonePath: string, worktrees: LocalWorktree[]) {
    const clone = path.resolve(clonePath);
    const inside = worktrees.flatMap((worktree) => {
      if (worktree.main || worktree.prunable !== undefined) return [];
      const relative = path.relative(clone, path.resolve(worktree.path));
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return [];
      return [{ worktree, relative: relative.split(path.sep).join('/') }];
    });
    if (!inside.length) return;
    const listed = await run(clone, ['check-ignore', '--stdin', '-z'], {
      input: inside.map((entry) => `${entry.relative}/\0`).join(''),
      okCodes: [1],
    })
      .then((out) => out.split('\0'))
      .catch(() => [] as string[]);
    const ignored = new Set(listed.filter(Boolean).map((entry) => entry.replace(/\/$/, '')));
    for (const entry of inside) if (ignored.has(entry.relative)) entry.worktree.ignored = true;
  }

  /** Two repositories can share one clone folder (a fork and its upstream), each with its own remote. */
  const cloneKey = (entry: LocalCloneEntry) => `${entry.path}\u0000${entry.remote}`;
  /** Git's version, read once: `worktree list -z` needs 2.36 and `fetch --no-write-fetch-head` 2.29. */
  let version: Promise<[number, number]> | undefined;
  // A failed or unreadable answer is not kept: the next pass asks again, rather than assuming an old Git for good.
  const gitVersion = (cwd: string): Promise<[number, number]> => {
    version ??= run(cwd, ['version']).then((out) => {
      const match = /(\d+)\.(\d+)/.exec(out);
      if (!match) throw new Error('Unreadable git version.');
      return [Number(match[1]), Number(match[2])] as [number, number];
    });
    return version.catch(() => {
      version = undefined;
      return [0, 0] as [number, number];
    });
  };
  const atLeast = ([major, minor]: [number, number], want: [number, number]) =>
    major > want[0] || (major === want[0] && minor >= want[1]);
  async function listWorktrees(cwd: string) {
    if (atLeast(await gitVersion(cwd), [2, 36]))
      try {
        return await run(cwd, ['worktree', 'list', '--porcelain', '-z']);
      } catch (error) {
        controller.signal.throwIfAborted();
        if ((error as { killed?: boolean }).killed) throw error;
      }
    // Older Git: newline-separated records, which the parser also reads.
    return run(cwd, ['worktree', 'list', '--porcelain']);
  }

  async function defaultBranch(entry: LocalCloneEntry, refresh: boolean): Promise<string | undefined> {
    if (!refresh && defaults.has(cloneKey(entry))) return defaults.get(cloneKey(entry)) ?? undefined;
    let found: string | undefined;
    try {
      found =
        (await run(entry.path, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${entry.remote}/HEAD`])).trim() ||
        undefined;
    } catch {
      /* No remote HEAD recorded: try the usual names. */
    }
    if (!found)
      for (const name of ['main', 'master', 'trunk', 'develop'])
        try {
          await run(entry.path, ['rev-parse', '--verify', '--quiet', `refs/remotes/${entry.remote}/${name}^{commit}`]);
          found = `${entry.remote}/${name}`;
          break;
        } catch {
          /* Not this one. */
        }
    defaults.set(cloneKey(entry), found ?? null);
    return found;
  }

  async function readWorktree(
    record: ReturnType<typeof parseWorktreeList>[number],
    main: boolean,
    base: string | undefined
  ): Promise<LocalWorktree> {
    const worktree: LocalWorktree = {
      // One canonical form everywhere (urls, subject ids, history, hidden keys): path.resolve of Git's path, which on
      // Windows turns C:/x/y into C:\x\y.
      path: canonicalPath(record.path),
      ...(record.branch ? { branch: record.branch } : {}),
      ...(record.head ? { head: record.head } : {}),
      main,
      detached: record.detached,
      ...(record.locked !== undefined ? { locked: record.locked } : {}),
      ...(record.prunable !== undefined ? { prunable: record.prunable } : {}),
    };
    // A folder Git would prune is gone: nothing to read.
    if (record.prunable !== undefined) return worktree;
    try {
      const [status, counts] = await Promise.all([
        run(record.path, [
          'status',
          '--porcelain=v2',
          '--branch',
          '-z',
          '--untracked-files=normal',
          '--ignore-submodules=dirty',
        ]),
        base && record.head
          ? run(record.path, ['rev-list', '--left-right', '--count', `${base}...HEAD`]).catch(() => '')
          : Promise.resolve(''),
      ]);
      worktree.status = parseStatus(status);
      const sides = parseLeftRight(counts);
      if (base && sides) worktree.base = { ref: base, ...sides };
      const [commit, index, paths] = await Promise.all([
        commitTime(record.path, worktree.status.oid ?? record.head),
        indexTime(record.path),
        Promise.all(statusPaths(status).map((file) => mtime(path.join(record.path, file)))),
      ]);
      const activity = lastActivity({ commit, index, paths });
      if (activity !== undefined) worktree.activity = activity;
    } catch (error) {
      controller.signal.throwIfAborted();
      worktree.error = error instanceof Error ? error.message : String(error);
    }
    return worktree;
  }

  async function readRepo(entry: LocalCloneEntry, refreshDefault: boolean): Promise<LocalWorkRepo> {
    const repo: LocalWorkRepo = { repo: entry.repo, clonePath: entry.path, remote: entry.remote, worktrees: [] };
    try {
      const [list, base, prs] = await Promise.all([
        listWorktrees(entry.path),
        defaultBranch(entry, refreshDefault),
        // Branches Open in worktree made, with their PR: one config read per repository. None is fine.
        run(entry.path, ['config', '--get-regexp', '^branch\\..*\\.gnosis-pr$'], { okCodes: [1] })
          .then(parseBranchPrs)
          .catch(() => new Map<string, string>()),
      ]);
      if (base) repo.defaultBranch = base;
      const all = parseWorktreeList(list);
      const records = all.filter((record) => !record.bare);
      repo.worktrees = await Promise.all(
        // The first record is the clone's own checkout, in Git's spelling of its path. Comparing with the configured
        // path would miss it when the two are spelled differently (Windows short names such as RUNNER~1, case).
        records.map((record) => readWorktree(record, record === all[0], base))
      );
      for (const worktree of repo.worktrees) {
        const pr = worktree.branch ? prs.get(worktree.branch) : undefined;
        if (pr) worktree.pr = pr;
      }
      await markIgnored(all[0] && !all[0].bare ? canonicalPath(all[0].path) : entry.path, repo.worktrees);
    } catch (error) {
      controller.signal.throwIfAborted();
      repo.error = error instanceof Error ? error.message : String(error);
    }
    repo.checkedAt = now();
    return repo;
  }

  /** Updates `<remote>/<default>` and then the base counts. A failed fetch keeps the counts and says so. */
  async function fetchBases(repos: LocalWorkRepo[], entries: LocalCloneEntry[]) {
    const updated = await Promise.all(
      repos.map(async (repo) => {
        const entry = entries.find((value) => value.repo.toLowerCase() === repo.repo.toLowerCase());
        if (!entry || !repo.defaultBranch?.startsWith(`${entry.remote}/`)) return repo;
        const branch = repo.defaultBranch.slice(entry.remote.length + 1);
        fetchedAt.set(cloneKey(entry), now());
        try {
          const quiet = atLeast(await gitVersion(entry.path), [2, 29]) ? ['--no-write-fetch-head'] : [];
          const sshCommand = (await run(entry.path, ['config', '--get', 'core.sshCommand']).catch(() => '')).trim();
          // No automatic gc or maintenance after a background fetch: it would run in the reader's repository.
          await run(
            entry.path,
            [
              '-c',
              'gc.auto=0',
              '-c',
              'maintenance.auto=false',
              'fetch',
              '--quiet',
              '--no-tags',
              ...quiet,
              '--recurse-submodules=no',
              entry.remote,
              branch,
            ],
            { timeout: fetchTimeout, batchSsh: { sshCommand } }
          );
        } catch (error) {
          controller.signal.throwIfAborted();
          return { ...repo, fetchError: error instanceof Error ? error.message : String(error) };
        }
        const ref = repo.defaultBranch;
        const worktrees = await Promise.all(
          repo.worktrees.map(async (worktree) => {
            if (!worktree.status || !worktree.head) return worktree;
            const sides = parseLeftRight(
              await run(worktree.path, ['rev-list', '--left-right', '--count', `${ref}...HEAD`]).catch(() => '')
            );
            return sides ? { ...worktree, base: { ref, ...sides } } : worktree;
          })
        );
        const rest = { ...repo, worktrees };
        delete rest.fetchError;
        return rest;
      })
    );
    return updated;
  }

  async function pass(fetch: 'always' | 'due' | 'never') {
    passes++;
    lastStart = now();
    const entries = options.clones();
    publish({ ...snapshot, refreshing: true });
    try {
      const repos = await Promise.all(entries.map((entry) => readRepo(entry, fetch === 'always')));
      const current = () => {
        // A clone unlinked during the pass is left out.
        const linked = new Set(options.clones().map((entry) => entry.repo.toLowerCase()));
        return (list: LocalWorkRepo[]) => list.filter((repo) => linked.has(repo.repo.toLowerCase()));
      };
      const due = entries.filter(
        (entry) =>
          fetch === 'always' ||
          (fetch === 'due' && now() - (fetchedAt.get(cloneKey(entry)) ?? -Infinity) >= fetchInterval)
      );
      // Earlier fetch failures stay shown until a fetch succeeds.
      const previous = new Map(snapshot.repos.map((repo) => [repo.repo.toLowerCase(), repo.fetchError]));
      const withFailures = repos.map((repo) => {
        const failure = previous.get(repo.repo.toLowerCase());
        return failure ? { ...repo, fetchError: failure } : repo;
      });
      if (!due.length) {
        publish({ repos: current()(withFailures), refreshing: false, checkedAt: now() });
        return;
      }
      publish({ repos: current()(withFailures), refreshing: true, checkedAt: now() });
      const dueRepos = new Set(due.map((entry) => entry.repo.toLowerCase()));
      const fetched = await fetchBases(
        withFailures.filter((repo) => dueRepos.has(repo.repo.toLowerCase())),
        due
      );
      const byRepo = new Map(fetched.map((repo) => [repo.repo.toLowerCase(), repo]));
      publish({
        repos: current()(withFailures.map((repo) => byRepo.get(repo.repo.toLowerCase()) ?? repo)),
        refreshing: false,
        checkedAt: now(),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      publish({ ...snapshot, refreshing: false });
      throw error;
    }
  }

  function start(fetch: 'always' | 'due' | 'never') {
    const work = pass(fetch).finally(() => {
      if (running === work) running = undefined;
    });
    running = work;
    return work;
  }

  return {
    snapshot: () => snapshot,
    passes: () => passes,
    /** Resolves with the snapshot after a pass that started at or after this call. */
    async refresh(reason: LocalWorkRefreshReason): Promise<LocalWorkSnapshot> {
      if (disposed) return snapshot;
      if (reason === 'focus' && now() - lastStart < focusGap) return snapshot;
      const fetch = reason === 'manual' ? 'always' : reason === 'poll' ? 'never' : 'due';
      if (!running) {
        await start(fetch).catch(() => {});
        return snapshot;
      }
      if (reason === 'poll') return snapshot;
      if (fetch === 'always') queuedFetch = true;
      queued ??= running
        .catch(() => {})
        .then(() => {
          queued = undefined;
          const always = queuedFetch;
          queuedFetch = false;
          if (disposed) return;
          return start(always ? 'always' : 'due');
        });
      await queued.catch(() => {});
      return snapshot;
    },
    dispose() {
      disposed = true;
      controller.abort();
    },
  };
}
export type LocalWorkService = ReturnType<typeof createLocalWorkService>;
