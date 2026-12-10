/**
 * Local work (docs/local-work.md): the worktrees of each linked clone and their state, as the "Local work" sidebar
 * section lists them. Pure and renderer-safe: the main process (src/local-work-service.ts) runs Git and hands the
 * renderer a `LocalWorkSnapshot`.
 */

/** One record of `git worktree list --porcelain -z`. */
export interface WorktreeListEntry {
  path: string;
  /** The checked-out commit. Absent for a bare repository or a worktree whose HEAD Git could not read. */
  head?: string;
  /** Short branch name (`refs/heads/` removed). Absent when detached. */
  branch?: string;
  bare: boolean;
  detached: boolean;
  /** Set when locked: the reason, or '' when none was given. */
  locked?: string;
  /** Set when Git would prune it (its folder is gone): the reason, or ''. */
  prunable?: string;
}

/** What `git status --porcelain=v2 -b -z` says about one worktree. */
export interface WorktreeStatus {
  /** The HEAD commit, or undefined on an unborn branch. */
  oid?: string;
  /** The branch, or undefined when detached. */
  branch?: string;
  upstream?: string;
  /** Commits on HEAD and not on the upstream. Only with an upstream. */
  ahead?: number;
  behind?: number;
  /** Tracked paths with staged or unstaged changes, conflicts included. */
  changed: number;
  /** Untracked entries that are not ignored. An untracked folder counts once, as `git status` lists it. */
  untracked: number;
  conflicted: number;
}

export interface LocalWorktree {
  path: string;
  branch?: string;
  head?: string;
  /** The clone's own checkout (the first record of `git worktree list`). */
  main: boolean;
  detached: boolean;
  locked?: string;
  prunable?: string;
  status?: WorktreeStatus;
  /** HEAD against the repository's base (`<remote>/<default branch>`): commits only on HEAD, and only on the base. */
  base?: { ref: string; ahead: number; behind: number };
  /** Why the status could not be read. */
  error?: string;
  /** Last activity (ms since the epoch): see `lastActivity`. Absent when nothing could be read. */
  activity?: number;
  /** The folder is inside the main clone and Git ignores it there (`.claude/worktrees/…`, `.worktrees/…`). */
  ignored?: boolean;
  /** The PR this branch was made for by Open in worktree (`branch.<name>.gnosis-pr`), so a fork PR's branch links too. */
  pr?: string;
}

export interface LocalWorkRepo {
  /** GitHub `owner/name`. */
  repo: string;
  clonePath: string;
  remote: string;
  /** `<remote>/<branch>` the base counts use, when the clone has one. */
  defaultBranch?: string;
  worktrees: LocalWorktree[];
  /** Why the worktrees could not be listed. */
  error?: string;
  /** The last fetch of the default branch failed with this message. The counts use the last fetched state. */
  fetchError?: string;
  checkedAt?: number;
}

export interface LocalWorkSnapshot {
  repos: LocalWorkRepo[];
  /** A refresh is running. */
  refreshing: boolean;
  checkedAt?: number;
}

export type LocalWorkRefreshReason = 'open' | 'focus' | 'poll' | 'manual' | 'clones';

const fieldsOf = (output: string) => (output.includes('\0') ? output.split('\0') : output.split('\n'));

/** Parses `git worktree list --porcelain`, with or without `-z`. Records are separated by an empty field. */
export function parseWorktreeList(output: string): WorktreeListEntry[] {
  const entries: WorktreeListEntry[] = [];
  let current: WorktreeListEntry | undefined;
  for (const field of fieldsOf(output)) {
    if (!field) {
      current = undefined;
      continue;
    }
    const space = field.indexOf(' ');
    const key = space === -1 ? field : field.slice(0, space);
    const value = space === -1 ? '' : field.slice(space + 1);
    if (key === 'worktree') {
      current = { path: value, bare: false, detached: false };
      entries.push(current);
      continue;
    }
    if (!current) continue;
    if (key === 'HEAD') current.head = value;
    else if (key === 'branch') current.branch = value.replace(/^refs\/heads\//, '');
    else if (key === 'bare') current.bare = true;
    else if (key === 'detached') current.detached = true;
    else if (key === 'locked') current.locked = value;
    else if (key === 'prunable') current.prunable = value;
  }
  return entries;
}

/** Parses `git status --porcelain=v2 --branch`, with or without `-z`. */
export function parseStatus(output: string): WorktreeStatus {
  const status: WorktreeStatus = { changed: 0, untracked: 0, conflicted: 0 };
  const fields = fieldsOf(output);
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (!field) continue;
    if (field.startsWith('# ')) {
      const [, key, ...rest] = field.split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') {
        if (value !== '(initial)') status.oid = value;
      } else if (key === 'branch.head') {
        if (value !== '(detached)') status.branch = value;
      } else if (key === 'branch.upstream') status.upstream = value;
      else if (key === 'branch.ab') {
        const match = /^\+(\d+) -(\d+)$/.exec(value);
        if (match) {
          status.ahead = Number(match[1]);
          status.behind = Number(match[2]);
        }
      }
      continue;
    }
    const kind = field[0];
    if (kind === '1') status.changed++;
    else if (kind === '2') {
      status.changed++;
      // With -z, a rename's original path is the next field.
      if (output.includes('\0')) i++;
    } else if (kind === 'u') {
      status.changed++;
      status.conflicted++;
    } else if (kind === '?') status.untracked++;
  }
  return status;
}

/** Parses `git config --get-regexp ^branch\..*\.gnosis-pr$`: the PR url Open in worktree made each branch for. */
export function parseBranchPrs(output: string): Map<string, string> {
  const prs = new Map<string, string>();
  for (const line of output.split('\n')) {
    const space = line.indexOf(' ');
    const key = space === -1 ? '' : line.slice(0, space);
    const url = line.slice(space + 1).trim();
    if (!key.startsWith('branch.') || !key.endsWith('.gnosis-pr') || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url))
      continue;
    const branch = key.slice('branch.'.length, -'.gnosis-pr'.length);
    if (branch) prs.set(branch, url);
  }
  return prs;
}

/** Parses `git rev-list --left-right --count <base>...HEAD`: the left side is the base's, the right side HEAD's. */
export function parseLeftRight(output: string): { behind: number; ahead: number } | undefined {
  const match = /^(\d+)\s+(\d+)\s*$/.exec(output.trim());
  return match ? { behind: Number(match[1]), ahead: Number(match[2]) } : undefined;
}

/**
 * Commits not pushed anywhere yet: ahead of the upstream when the branch has one, else ahead of the repository's base
 * (a branch that was never pushed). Undefined when neither is known.
 */
export function unpushedCount(worktree: LocalWorktree): number | undefined {
  // An upstream deleted on the remote has no ahead count: fall back to the base.
  if (worktree.status?.upstream && worktree.status.ahead !== undefined) return worktree.status.ahead;
  return worktree.base?.ahead;
}
export const uncommittedCount = (worktree: LocalWorktree) =>
  (worktree.status?.changed ?? 0) + (worktree.status?.untracked ?? 0);

/** Work in progress: uncommitted changes, unpushed commits, or a status Gnosis could not read. */
export function isActiveWorktree(worktree: LocalWorktree): boolean {
  return !!worktree.error || uncommittedCount(worktree) > 0 || (unpushedCount(worktree) ?? 0) > 0;
}

/** The name a worktree goes by: its branch, else its folder. */
export function worktreeLabel(worktree: Pick<LocalWorktree, 'branch' | 'head' | 'path' | 'status'>): string {
  const branch = worktree.branch ?? worktree.status?.branch;
  if (branch) return branch;
  // A detached worktree (often an agent's or a tool's) goes by its folder; its state says detached.
  return worktree.path.split(/[\\/]/).filter(Boolean).at(-1) ?? worktree.path;
}

/** "3 unpushed · 2 uncommitted", or '' for a clean worktree. Phase 3's PR badge uses the same words. */
export function worktreeSummary(worktree: LocalWorktree): string {
  const parts: string[] = [];
  const unpushed = unpushedCount(worktree) ?? 0;
  const uncommitted = uncommittedCount(worktree);
  if (unpushed) parts.push(`${unpushed} unpushed`);
  if (uncommitted) parts.push(`${uncommitted} uncommitted`);
  if (worktree.status?.conflicted) parts.push(`${worktree.status.conflicted} conflicted`);
  return parts.join(' · ');
}

/** States worth a word beside the name. */
export function worktreeStates(worktree: LocalWorktree): string[] {
  const states: string[] = [];
  if (worktree.error) states.push('unavailable');
  if (worktree.detached) states.push('detached');
  if (worktree.locked !== undefined) states.push('locked');
  return states;
}

/** A hidden worktree's key: per repository and folder, so a reused folder name in another clone stays listed. */
export const worktreeKey = (repo: string, path: string) => `${repo.toLowerCase()}\u0000${path}`;

/**
 * When a worktree last saw work: the latest of its HEAD commit's committer date, its index file's modification time,
 * and the modification times of the changed and untracked paths `git status` reported. Undefined when none is known.
 */
export function lastActivity(times: {
  commit?: number;
  index?: number;
  paths?: readonly (number | undefined)[];
}): number | undefined {
  const known = [times.commit, times.index, ...(times.paths ?? [])].filter(
    (time): time is number => typeof time === 'number' && Number.isFinite(time) && time > 0
  );
  return known.length ? Math.max(...known) : undefined;
}

/**
 * The paths `git status --porcelain=v2 -z` lists as changed, conflicted or untracked, at most `cap`, in its order.
 * Their modification times feed `lastActivity`. A rename lists its new path.
 */
export function statusPaths(output: string, cap = 50): string[] {
  const fields = output.split('\0');
  const paths: string[] = [];
  for (let i = 0; i < fields.length && paths.length < cap; i++) {
    const field = fields[i];
    if (!field || field.startsWith('# ')) continue;
    if (field[0] === '1') paths.push(field.split(' ').slice(8).join(' '));
    else if (field[0] === '2') {
      paths.push(field.split(' ').slice(9).join(' '));
      i++;
    } else if (field[0] === 'u') paths.push(field.split(' ').slice(10).join(' '));
    else if (field[0] === '?') paths.push(field.slice(2));
  }
  return paths.filter(Boolean);
}

const segments = (value: string) => value.split(/[\\/]+/).filter(Boolean);
/**
 * The name a worktree's row shows: its folder, relative to the folder that holds the main clone
 * (`gnosis-wt/local-work-explain`), or the clone's own folder name (`gnosis`). A folder elsewhere shows in full.
 */
export function worktreeFolderLabel(worktreePath: string, clonePath: string): string {
  const clone = segments(clonePath);
  const folder = segments(worktreePath);
  const parent = clone.slice(0, -1);
  const under = folder.length > parent.length && parent.every((part, i) => folder[i] === part);
  return under ? folder.slice(parent.length).join('/') : worktreePath;
}

/** How many worktrees a repository lists before "N more". */
export const RECENT_WORKTREES = 5;

export interface WorktreeList {
  /** Listed open: the most recent, detached ones only when open. */
  recent: LocalWorktree[];
  /** Folded under "N more", in the same order. */
  more: LocalWorktree[];
  /** Worktrees the reader hid. */
  hidden: number;
  /** Worktrees left out because Git ignores their folder in the clone, while ignored ones are not shown. */
  ignored: number;
}

/**
 * The sidebar's list for one repository: newest activity first; on a tie (or no known activity) work in progress
 * before clean, then by name, the clone's own checkout first. The `limit` most recent show; the rest fold, and
 * detached worktrees always fold. The open worktree always shows, and is never hidden by an ignore rule. Worktrees Git
 * would prune (their folder is gone) are left out; the service drops bare entries before this.
 */
export function listWorktrees(
  repo: string,
  worktrees: readonly LocalWorktree[],
  options: { hidden: ReadonlySet<string>; showIgnored?: boolean; open?: string; limit?: number; clonePath?: string }
): WorktreeList {
  const list: WorktreeList = { recent: [], more: [], hidden: 0, ignored: 0 };
  const listed: LocalWorktree[] = [];
  for (const worktree of worktrees) {
    if (worktree.prunable !== undefined) continue;
    const open = worktree.path === options.open;
    if (!open && options.hidden.has(worktreeKey(repo, worktree.path))) {
      list.hidden++;
      continue;
    }
    if (!open && worktree.ignored && !options.showIgnored) {
      list.ignored++;
      continue;
    }
    listed.push(worktree);
  }
  const name = (worktree: LocalWorktree) =>
    options.clonePath ? worktreeFolderLabel(worktree.path, options.clonePath) : worktreeLabel(worktree);
  listed.sort(
    (a, b) =>
      (b.activity ?? 0) - (a.activity ?? 0) ||
      Number(isActiveWorktree(b)) - Number(isActiveWorktree(a)) ||
      Number(b.main) - Number(a.main) ||
      name(a).localeCompare(name(b)) ||
      a.path.localeCompare(b.path)
  );
  const limit = options.limit ?? RECENT_WORKTREES;
  for (const worktree of listed) {
    const open = worktree.path === options.open;
    if (open || (!worktree.detached && list.recent.length < limit)) list.recent.push(worktree);
    else list.more.push(worktree);
  }
  return list;
}

/** Watched repositories that have no linked clone yet, for "Link a clone…". */
export function reposWithoutClone(watched: readonly string[], linked: readonly { repo: string }[]): string[] {
  const has = new Set(linked.map((entry) => entry.repo.toLowerCase()));
  return watched.filter((repo) => !has.has(repo.toLowerCase()));
}

/**
 * The folder of a worktree Local work lists for `repo`, canonical (`resolve`), or a throw: main's `knownWorktree`, which
 * every request about a worktree goes through. Only listed worktrees that are not prunable pass: a folder Local work
 * does not list (a conflict or PR-action worktree Gnosis made, any other folder) is refused.
 */
export function listedWorktree(
  snapshot: LocalWorkSnapshot,
  repo: unknown,
  folder: unknown,
  resolve: (value: string) => string,
  /** How two canonical folders compare: main lower-cases them on Windows (`folderKey`). */
  key: (canonical: string) => string = (value) => value
): string {
  if (typeof repo !== 'string' || typeof folder !== 'string') throw new Error('Invalid worktree.');
  const wanted = key(resolve(folder));
  const listed = snapshot.repos
    .find((entry) => entry.repo.toLowerCase() === repo.toLowerCase())
    ?.worktrees.find((entry) => key(resolve(entry.path)) === wanted && entry.prunable === undefined);
  if (!listed) throw new Error('This worktree is not listed under Local work. Refresh Local work and try again.');
  return resolve(listed.path);
}
