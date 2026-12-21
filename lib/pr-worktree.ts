/**
 * Open in worktree (docs/local-work.md, "Open in worktree"): a worktree of a PR in a linked clone, to work on it, run it
 * and test it. This module is pure and renderer-safe: the shapes main and the renderer exchange, and the rules both
 * sides apply. Main (src/pr-worktree-service.ts) runs every Git command.
 */
import { validRefName } from './local-work-base';
import type { ReviewMember } from './workbench';

/** The PR as the renderer names it. Main checks every field again (`validWorktreePr`). */
export interface WorktreePr {
  url: string;
  number: number;
  /** The base repository, `owner/name`. */
  repo: string;
  /** The head repository: the same as `repo`, or a fork. */
  headRepo: string;
  headBranch: string;
  headSha?: string;
  /**
   * GitHub reports no head repository (the fork was deleted): a fork, whose head is only at `refs/pull/N/head`. `headRepo`
   * then holds the base repository and names nothing.
   */
  headRepoUnknown?: true;
}

/** The steps of Open in worktree, as main reports them (and `setup`, which the renderer starts). */
export type WorktreePhase = 'fetching' | 'creating' | 'copying' | 'setup';
export const WORKTREE_PHASES: readonly WorktreePhase[] = ['fetching', 'creating', 'copying', 'setup'];

export type OpenWorktreeResult =
  | {
      status: 'opened';
      /** The repository Local work lists the worktree under (the linked clone's). */
      repo: string;
      path: string;
      branch: string;
      /** A new worktree, rather than the one that already had the branch. */
      created: boolean;
      fork: boolean;
      /** Setup files copied from the main checkout, and the ones left alone with why. */
      copied: string[];
      skipped: { path: string; reason: string }[];
      /** The saved setup command, which the renderer starts in the terminal drawer. */
      setupCommand?: string;
    }
  | { status: 'no-clone'; repo: string }
  /** No remote of the clone points at the repository the PR's branch is in: the reader picks one. */
  | { status: 'choose-remote'; repo: string; remotes: { name: string; url: string }[] }
  /** `phase`: the step it failed in. `cancelled`: the reader chose Cancel. */
  | { status: 'failed'; message: string; phase?: WorktreePhase; cancelled?: true };

/** What removing a worktree would lose (main's `removalCheck`). */
export interface WorktreeRemoval {
  repo: string;
  path: string;
  branch?: string;
  /** Refused outright: the main checkout, a locked worktree. Nothing removes it. */
  refusal?: string;
  /** Tracked files with changes (staged or not), conflicts included. */
  uncommitted: string[];
  /** Untracked files that are not ignored. */
  untracked: string[];
  /** Commits on HEAD that no remote-tracking ref has. */
  unpushed: { sha: string; subject: string }[];
  /** More than the listed entries: the counts are whole. */
  counts: { uncommitted: number; untracked: number; unpushed: number };
  /** The state the reader saw. A forced removal must name it, so nothing new is discarded unseen. */
  token: string;
}

export const removalLosses = (removal: Pick<WorktreeRemoval, 'counts'>) =>
  removal.counts.uncommitted + removal.counts.untracked + removal.counts.unpushed;

export type WorktreeRemoveResult =
  | { status: 'removed'; branch?: string; closedTerminals: number }
  | { status: 'blocked'; removal: WorktreeRemoval }
  | { status: 'failed'; message: string };

/** How a worktree's branch stands against the PR's branch on GitHub (main's `sync`). */
export interface WorktreeSync {
  state: 'up-to-date' | 'behind' | 'ahead' | 'diverged' | 'unknown';
  /** Commits here that the PR's branch lacks. */
  ahead: number;
  /** Commits on the PR's branch that are not here. */
  behind: number;
  /** The fetched tip of the PR's branch, which Pull fast-forwards to. */
  target?: string;
  /** The ref compared with: `origin/feature`, or `refs/gnosis/pull/12/head` for a fork without a remote. */
  targetRef?: string;
  canPull: boolean;
  /** Why Pull is off, when it is shown but cannot run. */
  reason?: string;
  /** A fork PR checked out without the fork as a remote: Gnosis can add it when GitHub allows maintainer edits. */
  forkWithoutRemote?: boolean;
  /** The last fetch of the PR's branch failed: the counts use what was fetched before. */
  fetchError?: string;
  checkedAt: number;
}

/** Per-clone setup (Settings › Repositories › Worktrees). Both start empty. */
export interface WorktreeSetup {
  /** Where new worktrees go. Absent: `<parent>/<clone>.worktrees`. */
  worktreeFolder?: string;
  /** Files copied from the main checkout into a new worktree, never overwriting and never as symlinks. */
  setupFiles?: string[];
  /** Run in the new worktree's terminal drawer, visibly. Never run until saved. */
  setupCommand?: string;
}

export const MAX_SETUP_FILES = 20;
export const MAX_SETUP_COMMAND = 500;

const repoName = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value) && value.split('/').every((part) => !/^\.+$/.test(part));

/** The PR as main accepts it: names Git could read as options or ranges are refused. */
export function validWorktreePr(value: unknown): WorktreePr | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const pr = value as Partial<Record<keyof WorktreePr, unknown>>;
  const unknownHead = pr.headRepoUnknown === true;
  if (!repoName(pr.repo) || (!unknownHead && !repoName(pr.headRepo))) return undefined;
  if (typeof pr.number !== 'number' || !Number.isSafeInteger(pr.number) || pr.number < 1) return undefined;
  if (!validRefName(pr.headBranch)) return undefined;
  if (typeof pr.url !== 'string' || !pr.url.toLowerCase().startsWith(`https://github.com/${pr.repo.toLowerCase()}/pull/`))
    return undefined;
  return {
    url: pr.url,
    number: pr.number,
    repo: pr.repo,
    headRepo: unknownHead ? pr.repo : (pr.headRepo as string),
    headBranch: pr.headBranch,
    ...(typeof pr.headSha === 'string' && /^[a-f\d]{40}$/i.test(pr.headSha) ? { headSha: pr.headSha } : {}),
    ...(unknownHead ? { headRepoUnknown: true as const } : {}),
  };
}

/**
 * The PR as Open in worktree names it. GitHub's null head repository (a deleted fork) arrives as `headRepoUnknown`, with
 * `headRepo` filled with the base repository; an empty `headRepo` is unknown too. Either is a fork, never a same-repo PR.
 */
export const worktreePrFor = (
  member: Pick<ReviewMember, 'url' | 'number' | 'repo' | 'headRepo' | 'headBranch' | 'headSha'> & { headRepoUnknown?: true }
): WorktreePr => ({
  url: member.url,
  number: member.number,
  repo: member.repo,
  headRepo: member.headRepoUnknown || !member.headRepo ? member.repo : member.headRepo,
  headBranch: member.headBranch,
  ...(member.headSha ? { headSha: member.headSha } : {}),
  ...(member.headRepoUnknown || !member.headRepo ? { headRepoUnknown: true as const } : {}),
});

export const isForkPr = (pr: Pick<WorktreePr, 'repo' | 'headRepo' | 'headRepoUnknown'>) =>
  pr.headRepoUnknown === true || pr.repo.toLowerCase() !== pr.headRepo.toLowerCase();

/** The other name a PR's branch takes when its own is someone else's: `<head owner>/<branch>`, or `pr-N/<branch>`. */
export const alternateBranch = (pr: Pick<WorktreePr, 'number' | 'headRepo' | 'headBranch' | 'headRepoUnknown'>) =>
  `${pr.headRepoUnknown ? `pr-${pr.number}` : pr.headRepo.split('/')[0]}/${pr.headBranch}`;

/** The settings as main keeps them: relative file paths inside the clone, one line of command, an absolute folder. */
export function normalizeWorktreeSetup(value: unknown, isAbsolute: (path: string) => boolean): WorktreeSetup {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof WorktreeSetup, unknown>>;
  const setup: WorktreeSetup = {};
  if (typeof raw.worktreeFolder === 'string' && raw.worktreeFolder.trim() && isAbsolute(raw.worktreeFolder.trim()))
    setup.worktreeFolder = raw.worktreeFolder.trim();
  if (Array.isArray(raw.setupFiles)) {
    const files = [
      ...new Set(
        raw.setupFiles
          .filter((file): file is string => typeof file === 'string')
          .map((file) => file.trim().replace(/\\/g, '/'))
          .filter(validSetupFile)
      ),
    ].slice(0, MAX_SETUP_FILES);
    if (files.length) setup.setupFiles = files;
  }
  if (typeof raw.setupCommand === 'string') {
    const command = raw.setupCommand.trim();
    if (command && command.length <= MAX_SETUP_COMMAND && !/[\r\n\0]/.test(command)) setup.setupCommand = command;
  }
  return setup;
}

/** A setup file: a relative path inside the clone, no `..`, no `.git`, no drive letter, no NUL. */
export function validSetupFile(file: string): boolean {
  if (!file || file.length > 500 || file.includes('\0')) return false;
  if (file.startsWith('/') || /^[a-z]:/i.test(file)) return false;
  const parts = file.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..') && parts[0].toLowerCase() !== '.git';
}

/**
 * A setup command for the clone's lockfile, offered in Settings and never run until saved. The first lockfile in this
 * order wins, so a repository with two picks its JavaScript one.
 */
export function suggestSetupCommand(rootFiles: readonly string[]): string | undefined {
  const has = new Set(rootFiles);
  if (has.has('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile';
  if (has.has('bun.lock') || has.has('bun.lockb')) return 'bun install --frozen-lockfile';
  if (has.has('yarn.lock')) return has.has('.yarnrc.yml') ? 'yarn install --immutable' : 'yarn install --frozen-lockfile';
  if (has.has('package-lock.json') || has.has('npm-shrinkwrap.json')) return 'npm ci';
  if (has.has('uv.lock')) return 'uv sync --frozen';
  if (has.has('poetry.lock')) return 'poetry install';
  if (has.has('Pipfile.lock')) return 'pipenv sync';
  if (has.has('Gemfile.lock')) return 'bundle install';
  if (has.has('composer.lock')) return 'composer install';
  if (has.has('Cargo.lock')) return 'cargo fetch';
  if (has.has('go.sum')) return 'go mod download';
  return undefined;
}

/** A branch name as a folder name: `/` becomes `-`, and characters a file system refuses go too. */
export function branchSlug(branch: string, fallback = 'worktree'): string {
  const slug = branch
    // eslint-disable-next-line no-control-regex
    .replace(/[/\\<>:"|?*\x00-\x1f]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.\s]+|[-.\s]+$/g, '')
    .slice(0, 80)
    .replace(/[-.\s]+$/, '');
  return slug || fallback;
}

/**
 * Where a new worktree goes: `<folder>/<slug>`, else `<slug>-2`, `<slug>-3` and on. A folder that exists is never used,
 * whatever it holds. Undefined when every name up to `-99` is taken.
 */
export function chooseWorktreeFolder(
  parent: string,
  slug: string,
  exists: (folder: string) => boolean,
  join: (...parts: string[]) => string
): string | undefined {
  for (let n = 1; n < 100; n++) {
    const folder = join(parent, n === 1 ? slug : `${slug}-${n}`);
    if (!exists(folder)) return folder;
  }
  return undefined;
}

/**
 * How Gnosis checks out a PR (design §1–2), from what the clone has:
 * - reuse: the branch is already checked out in a worktree of this clone, the main checkout included;
 * - create: a new worktree, on the local branch that exists or one made from the PR's branch.
 *
 * A branch Gnosis made for this PR (marked `branch.<name>.gnosis-pr`) comes first, under either name. An unmarked branch
 * with the head branch's name is the PR's only for a same-repository PR, or when it tracks `<remote>/<headBranch>`:
 * a fork PR's `main` is not your `main`. Otherwise the branch is made as `<head owner>/<head branch>` (`alternateBranch`),
 * so an existing branch is never taken over or moved. Tracking PRs track `<remote>/<headBranch>`; other fork PRs fetch
 * `refs/pull/N/head`.
 */
export type CheckoutPlan =
  | { kind: 'reuse'; path: string; branch: string }
  | {
      kind: 'create';
      branch: string;
      /** Fetched from `refs/pull/N/head` into `refs/gnosis/pull/N/head`, not from a branch of a remote. */
      fork: boolean;
      /** The local branch exists already: the worktree checks it out as it is. */
      existing: boolean;
    }
  | { kind: 'refuse'; message: string };

export interface CheckoutInput {
  pr: WorktreePr;
  /** Fetch the PR's branch from this remote's `refs/heads/<headBranch>` (it points at the head repository). */
  tracking: boolean;
  /** The remote the branch comes from, for "does this branch track the PR's branch". */
  remote?: string;
  /** `git worktree list`: path and checked-out branch of each worktree, prunable ones left out. */
  worktrees: readonly { path: string; branch?: string; prunable?: string; bare?: boolean }[];
  /** Local branches by name: whether each was made for this PR (`branch.<name>.gnosis-pr`), and its upstream. */
  branches: ReadonlyMap<string, { pr?: string; upstream?: string }>;
}

export function planCheckout({ pr, tracking, remote, worktrees, branches }: CheckoutInput): CheckoutPlan {
  const ownedBy = (name: string) => branches.get(name)?.pr;
  const checkedOut = (name: string) =>
    worktrees.find((worktree) => !worktree.bare && worktree.prunable === undefined && worktree.branch === name);
  const at = (name: string, existing: boolean): CheckoutPlan => {
    const held = checkedOut(name);
    return held ? { kind: 'reuse', path: held.path, branch: name } : { kind: 'create', branch: name, fork: !tracking, existing };
  };
  const name = pr.headBranch;
  const alternate = alternateBranch(pr);
  // A branch Gnosis made for this PR earlier, under either name (also after Add fork remote), comes first.
  for (const candidate of [name, alternate]) if (ownedBy(candidate) === pr.url) return at(candidate, true);
  if (ownedBy(name)) {
    if (!isForkPr(pr)) return { kind: 'refuse', message: `The branch ${name} was made for another PR (${ownedBy(name)}).` };
  } else if (branches.has(name)) {
    // An unmarked branch of that name is the PR's only for a same-repo PR, or when it tracks the PR's branch.
    const tracksPr = tracking && !!remote && branches.get(name)?.upstream === `${remote}/${name}`;
    if (!isForkPr(pr) || tracksPr) return at(name, true);
  } else return at(name, false);
  if (!validRefName(alternate)) return { kind: 'refuse', message: `A branch named ${name} exists already.` };
  if (branches.has(alternate))
    return { kind: 'refuse', message: `Branches named ${name} and ${alternate} exist already and are not this PR’s.` };
  return { kind: 'create', branch: alternate, fork: !tracking, existing: false };
}

/** The private ref a fork PR's head is fetched into: not a branch, not under a remote, so nothing else moves it. */
export const forkPrRef = (number: number) => `refs/gnosis/pull/${number}/head`;

/**
 * Pull (design §5): fast-forward only, never a merge commit, a rebase or a push. Pull is offered when the branch is
 * behind and not ahead, and is off with a reason when uncommitted changes touch a file the pull would change, when a
 * merge, rebase or conflict is in progress, or when HEAD is not the branch.
 */
export function pullPlan(input: {
  ahead: number;
  behind: number;
  /** HEAD is the worktree's branch, not detached. */
  onBranch: boolean;
  /** A merge, rebase, cherry-pick or revert is in progress, or the index has conflicts. */
  busy: boolean;
  /** Files with uncommitted changes, untracked ones included. */
  dirty: readonly string[];
  /** Files the pull would change. Only needed when behind. */
  incoming: readonly string[];
}): Pick<WorktreeSync, 'state' | 'canPull' | 'reason'> {
  const { ahead, behind } = input;
  const state: WorktreeSync['state'] =
    ahead && behind ? 'diverged' : behind ? 'behind' : ahead ? 'ahead' : 'up-to-date';
  if (state !== 'behind') return { state, canPull: false };
  if (!input.onBranch) return { state, canPull: false, reason: 'HEAD is detached. Check out the branch to pull.' };
  if (input.busy)
    return { state, canPull: false, reason: 'A merge, rebase or conflict is in progress. Finish it in the terminal.' };
  const incoming = new Set(input.incoming);
  const overlap = input.dirty.filter((file) => incoming.has(file));
  if (overlap.length)
    return {
      state,
      canPull: false,
      reason: `Uncommitted changes in ${overlap.length === 1 ? overlap[0] : `${overlap.length} files`} would conflict with the pull. Commit or discard ${overlap.length === 1 ? 'it' : 'them'} first.`,
    };
  return { state, canPull: true };
}

/** "PR has 3 new commits", "Diverged: 2 here, 1 on GitHub", or '' when there is nothing to say. */
export function syncLabel(sync: Pick<WorktreeSync, 'state' | 'ahead' | 'behind'>): string {
  if (sync.state === 'behind') return `PR has ${sync.behind} new ${sync.behind === 1 ? 'commit' : 'commits'}`;
  if (sync.state === 'diverged') return `Diverged: ${sync.ahead} here, ${sync.behind} on GitHub`;
  return '';
}

/** Lists from `git status --porcelain=v2 -z --untracked-files=all`: changed (tracked) and untracked paths. */
export function statusFiles(output: string): { changed: string[]; untracked: string[]; conflicted: number } {
  const fields = output.split('\0');
  const changed: string[] = [];
  const untracked: string[] = [];
  let conflicted = 0;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (!field || field.startsWith('# ')) continue;
    if (field[0] === '1') changed.push(field.split(' ').slice(8).join(' '));
    else if (field[0] === '2') {
      changed.push(field.split(' ').slice(9).join(' '));
      // A rename's original path is the next field: it changes too.
      if (fields[i + 1]) changed.push(fields[i + 1]);
      i++;
    } else if (field[0] === 'u') {
      changed.push(field.split(' ').slice(10).join(' '));
      conflicted++;
    } else if (field[0] === '?') untracked.push(field.slice(2));
  }
  return { changed: changed.filter(Boolean), untracked: untracked.filter(Boolean), conflicted };
}

/** The stack member "Open in worktree" opens for a whole stack: its top PR, the one no other member builds on. */
export function stackTopMember<T extends Pick<ReviewMember, 'url'>>(members: readonly T[], edges: readonly { parent: string; child: string }[]): T | undefined {
  const parents = new Set(edges.map((edge) => edge.parent));
  return [...members].reverse().find((member) => !parents.has(member.url)) ?? members.at(-1);
}

/** A worktree is ready to remove after its PR merged or closed: nothing uncommitted and nothing unpushed. */
export function cleanAndPushed(worktree: {
  status?: { oid?: string; changed: number; untracked: number; conflicted: number; upstream?: string; ahead?: number };
  head?: string;
  error?: string;
  main?: boolean;
  locked?: string;
}, prHeadSha?: string): boolean {
  if (worktree.main || worktree.error || worktree.locked !== undefined || !worktree.status) return false;
  const status = worktree.status;
  if (status.changed || status.untracked || status.conflicted) return false;
  if (status.upstream && status.ahead !== undefined) return status.ahead === 0;
  // No upstream (a fork PR's branch): pushed only when HEAD is the PR's head.
  const head = worktree.status.oid ?? worktree.head;
  return !!prHeadSha && !!head && head.toLowerCase() === prHeadSha.toLowerCase();
}

// ── Requests from anywhere in the renderer (menus, the palette, the header), handled once in HomePage ──

/** Shows a worktree on its own page with its terminal drawer open. */
export const requestWorktreeTerminal = (target: { repo: string; path: string }) =>
  window.dispatchEvent(new CustomEvent('gnosis-worktree-terminal', { detail: target }));
/**
 * Starts "Remove worktree…" for a listed worktree. `confirmed`: the reader chose removal in one click ("PR merged ·
 * Remove worktree"), so a clean worktree goes without the confirmation step. Main checks again either way.
 */
export const requestWorktreeRemoval = (target: {
  repo: string;
  path: string;
  branch?: string;
  confirmed?: boolean;
  /** The PR's head as GitHub reports it: commits up to it count as pushed (a squash-merged, pruned branch). */
  prHeadSha?: string;
}) =>
  window.dispatchEvent(new CustomEvent('gnosis-remove-worktree', { detail: target }));
