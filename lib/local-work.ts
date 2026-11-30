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

export interface WorktreeGroups {
  /** Work in progress, listed open. */
  active: LocalWorktree[];
  /** Nothing to review: collapsed under "N up to date". */
  clean: LocalWorktree[];
  /** Worktrees the reader hid. */
  hidden: number;
}

/**
 * The sidebar's order for one repository: active worktrees first, clean ones apart; each group by name, the clone's
 * own checkout first on a tie. Worktrees Git would prune (their folder is gone) are left out; the service drops bare
 * entries before this.
 */
export function groupWorktrees(
  repo: string,
  worktrees: readonly LocalWorktree[],
  hidden: ReadonlySet<string>
): WorktreeGroups {
  const groups: WorktreeGroups = { active: [], clean: [], hidden: 0 };
  for (const worktree of worktrees) {
    if (worktree.prunable !== undefined) continue;
    if (hidden.has(worktreeKey(repo, worktree.path))) {
      groups.hidden++;
      continue;
    }
    (isActiveWorktree(worktree) ? groups.active : groups.clean).push(worktree);
  }
  const order = (a: LocalWorktree, b: LocalWorktree) =>
    worktreeLabel(a).localeCompare(worktreeLabel(b)) || Number(b.main) - Number(a.main) || a.path.localeCompare(b.path);
  groups.active.sort(order);
  groups.clean.sort(order);
  return groups;
}

/** Watched repositories that have no linked clone yet, for "Link a clone…". */
export function reposWithoutClone(watched: readonly string[], linked: readonly { repo: string }[]): string[] {
  const has = new Set(linked.map((entry) => entry.repo.toLowerCase()));
  return watched.filter((repo) => !has.has(repo.toLowerCase()));
}
