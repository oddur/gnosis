import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import nodePath from 'node:path';
import { childProcesses } from '../lib/child-processes';
import { parseGitHubRemote, type LocalCloneEntry } from '../lib/local-clone';
import { parseLeftRight, parseStatus, parseWorktreeList, type LocalWorkSnapshot } from '../lib/local-work';
import { validRefName } from '../lib/local-work-base';
import { localGitEnvironment, runLocalGit, type LocalGitRunner } from '../lib/local-work-git';
import {
  branchSlug,
  chooseWorktreeFolder,
  alternateBranch,
  forkPrRef,
  isForkPr,
  planCheckout,
  pullPlan,
  statusFiles,
  suggestSetupCommand,
  validSetupFile,
  validWorktreePr,
  type OpenWorktreeResult,
  type WorktreePr,
  type WorktreeRemoval,
  type WorktreeRemoveResult,
  type WorktreePhase,
  type WorktreeSync,
} from '../lib/pr-worktree';

/**
 * Open in worktree (docs/local-work.md, "Open in worktree"): the Git work behind it, in main only. Every command goes
 * through `runLocalGit` (no prompts, no optional locks, no inherited GIT_DIR), with an argument array and a timeout.
 *
 * Safety rules:
 * - A worktree goes in a folder that does not exist yet (`-2` suffixes); nothing is overwritten.
 * - An existing local branch is never moved. A fork PR whose branch name is taken gets `<owner>/<branch>`.
 * - Removal refuses the main checkout and locked worktrees, and refuses while anything would be lost (uncommitted
 *   changes, untracked files, commits on no remote). A forced removal must name the state the reader saw.
 * - A branch is deleted only when no worktree has it and every commit on it is on a remote (or the PR's fetched head).
 * - Pull is `git merge --ff-only` to the commit the reader saw, only when nothing uncommitted would conflict.
 * - Nothing is ever pushed.
 */

export const FETCH_TIMEOUT_MS = 120_000;
export const CHECKOUT_TIMEOUT_MS = 300_000;
export const CLONE_TIMEOUT_MS = 60 * 60_000;
const SHORT_TIMEOUT_MS = 15_000;
/** Lists in a removal question stop here; the counts are whole. */
const LIST_LIMIT = 50;

export interface PrWorktreeServiceOptions {
  /** The linked clones with their worktree settings, read fresh (Settings › Repositories). */
  clones: () => LocalCloneEntry[];
  snapshot: () => LocalWorkSnapshot;
  /** main's `knownWorktree`: the listed folder, canonical, or a throw. */
  listed: (repo: unknown, folder: unknown) => string;
  /** A Local work pass that resolves once the new state is published. */
  refresh: () => Promise<unknown>;
  /** Ends a worktree's terminals (with the existing notice). Returns how many were running. */
  closeTerminals?: (folder: string) => number;
  git?: LocalGitRunner;
  now?: () => number;
  fetchIntervalMs?: number;
  path?: typeof nodePath;
}

/**
 * `git config --get-regexp ^remote\..*\.url$`: each remote's URL as configured. Not `git remote -v`, which shows URLs
 * after `insteadOf` rewriting: the configured URL is the one that names the GitHub repository.
 */
export function parseRemotes(output: string): { name: string; url: string }[] {
  const remotes = new Map<string, string>();
  for (const line of output.split('\n')) {
    const match = /^remote\.(.+)\.url (.+)$/.exec(line.trim());
    // A name Git could read as an option, or that holds a space, is never passed to it.
    if (match && /^[\w.][\w./-]*$/.test(match[1]) && !remotes.has(match[1])) remotes.set(match[1], match[2].trim());
  }
  return [...remotes].map(([name, url]) => ({ name, url }));
}

/** The remotes whose URL is this GitHub repository: https, ssh and `.git` spellings alike, case-insensitive. */
export function matchingRemotes(remotes: readonly { name: string; url: string }[], repo: string): string[] {
  return remotes.filter((remote) => parseGitHubRemote(remote.url)?.toLowerCase() === repo.toLowerCase()).map((remote) => remote.name);
}

/**
 * Which remote the PR's branch comes from. The remote that points at the head repository tracks the branch itself (a
 * same-repository PR, or a fork added as a remote). Else, for a fork, the remote of the base repository serves
 * `refs/pull/N/head`. The clone's configured remote wins a tie. A remote the reader picked (saved on the branch as
 * `branch.<name>.gnosis-remote`) is used only when nothing matches.
 */
export function chooseRemote(
  remotes: readonly { name: string; url: string }[],
  pr: Pick<WorktreePr, 'repo' | 'headRepo' | 'headRepoUnknown'>,
  preferred: string,
  picked?: string
): { remote: string; tracking: boolean } | undefined {
  const prefer = (names: string[]) => (names.includes(preferred) ? preferred : names.includes('origin') ? 'origin' : names[0]);
  // A deleted fork has no repository to match: its head is only at refs/pull/N/head on the base repository.
  const head = pr.headRepoUnknown ? [] : matchingRemotes(remotes, pr.headRepo);
  if (head.length) return { remote: prefer(head), tracking: true };
  const fork = isForkPr(pr);
  const base = fork ? matchingRemotes(remotes, pr.repo) : [];
  if (base.length) return { remote: prefer(base), tracking: false };
  if (picked && remotes.some((remote) => remote.name === picked)) return { remote: picked, tracking: !fork };
  return undefined;
}

/** `<parent>/<clone>.worktrees`, or the folder set in Settings. */
export function worktreeParent(clonePath: string, setting: string | undefined, path: typeof nodePath = nodePath) {
  if (setting && path.isAbsolute(setting)) return setting;
  const clone = path.resolve(clonePath);
  return path.join(path.dirname(clone), `${path.basename(clone)}.worktrees`);
}

const exists = (file: string) => {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
};

/** Whether `child` is `root` itself or inside it. Both resolved. */
const inside = (root: string, child: string, path: typeof nodePath = nodePath) => {
  const relative = path.relative(root, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/**
 * Whether the folders above a destination in the worktree stay inside it. Each part that exists is checked before any
 * folder is made: a symlink (which a branch can commit) must resolve inside the worktree, and a file is no folder.
 * Parts that don't exist are made as real folders.
 */
async function foldersStayInside(target: string, parts: readonly string[]): Promise<boolean> {
  let current = target;
  for (const part of parts) {
    current = nodePath.join(current, part);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(current);
    } catch {
      return true;
    }
    if (stat.isSymbolicLink()) {
      const real = await fs.promises.realpath(current).catch(() => undefined);
      if (!real || !inside(target, real) || !(await fs.promises.stat(real)).isDirectory()) return false;
    } else if (!stat.isDirectory()) return false;
  }
  return true;
}

/**
 * Copies setup files (`.env` and similar) from the main checkout into a new worktree: real copies, never symlinks,
 * never over a file that exists. A source outside the clone (through a symlink), a folder, or a destination whose
 * folder leads out of the worktree is skipped with the reason. Nothing here fails the caller: a file that can't be
 * copied is skipped.
 */
export async function copySetupFiles(
  from: string,
  to: string,
  files: readonly string[]
): Promise<{ copied: string[]; skipped: { path: string; reason: string }[] }> {
  const copied: string[] = [];
  const skipped: { path: string; reason: string }[] = [];
  let root: string;
  let target: string;
  try {
    root = await fs.promises.realpath(from);
    target = await fs.promises.realpath(to);
  } catch {
    return { copied, skipped: files.map((file) => ({ path: file, reason: 'could not be copied' })) };
  }
  for (const file of files) {
    try {
      if (!validSetupFile(file)) {
        skipped.push({ path: file, reason: 'not a path inside the clone' });
        continue;
      }
      const parts = file.split('/');
      let source: string;
      try {
        source = await fs.promises.realpath(nodePath.join(root, ...parts));
      } catch {
        skipped.push({ path: file, reason: 'not in the main checkout' });
        continue;
      }
      if (!inside(root, source) || source === root) {
        skipped.push({ path: file, reason: 'points outside the clone' });
        continue;
      }
      if (!(await fs.promises.stat(source)).isFile()) {
        skipped.push({ path: file, reason: 'not a file' });
        continue;
      }
      // The folder it goes in must be the worktree's own: checked before anything is made, and again after.
      if (!(await foldersStayInside(target, parts.slice(0, -1)))) {
        skipped.push({ path: file, reason: 'its folder points outside the worktree' });
        continue;
      }
      const destination = nodePath.join(target, ...parts);
      await fs.promises.mkdir(nodePath.dirname(destination), { recursive: true });
      if (!inside(target, await fs.promises.realpath(nodePath.dirname(destination)))) {
        skipped.push({ path: file, reason: 'its folder points outside the worktree' });
        continue;
      }
      // COPYFILE_EXCL: never over a file that exists (the branch may track one with the same name).
      await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      copied.push(file);
    } catch (error) {
      skipped.push({
        path: file,
        reason: (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'exists in the worktree' : 'could not be copied',
      });
    }
  }
  return { copied, skipped };
}

/** The clone URL for a repository, in the same form as the clone's own remote (SSH or HTTPS). */
export function repositoryUrl(repo: string, like?: string): string {
  return like && /^(?:ssh:\/\/|git@)/i.test(like.trim()) ? `git@github.com:${repo}.git` : `https://github.com/${repo}.git`;
}

/** Git's progress line, as "Receiving objects: 45%". */
export function cloneProgress(line: string): string | undefined {
  const match = /^(?:remote: )?([A-Z][\w ]+):\s+(\d+)%/.exec(line.trim());
  return match ? `${match[1]}: ${match[2]}%` : undefined;
}

export function createPrWorktreeService(options: PrWorktreeServiceOptions) {
  const git = options.git ?? runLocalGit;
  const path = options.path ?? nodePath;
  const now = options.now ?? Date.now;
  const fetchInterval = options.fetchIntervalMs ?? 10 * 60_000;
  /** When each worktree's PR branch was fetched last, and in which Refresh: the reader's Refresh makes every one due. */
  const fetchedAt = new Map<string, number>();
  const fetchedIn = new Map<string, number>();
  let refreshes = 0;
  const fetchErrors = new Map<string, string>();

  const run = (
    cwd: string,
    args: string[],
    extra: { timeout?: number; okCodes?: number[]; batchSsh?: { sshCommand?: string }; signal?: AbortSignal } = {}
  ) =>
    git(cwd, args, {
      timeout: extra.timeout ?? SHORT_TIMEOUT_MS,
      ...(extra.okCodes ? { okCodes: extra.okCodes } : {}),
      ...(extra.batchSsh ? { batchSsh: extra.batchSsh } : {}),
      ...(extra.signal ? { signal: extra.signal } : {}),
    });
  const remotesOf = async (cwd: string) =>
    parseRemotes(await run(cwd, ['config', '--get-regexp', '^remote\\..*\\.url$'], { okCodes: [1] }));
  const sshCommand = async (cwd: string) => (await run(cwd, ['config', '--get', 'core.sshCommand'], { okCodes: [1] }).catch(() => '')).trim();
  /** A network fetch in the reader's repository: no gc or maintenance after it, SSH in batch mode. */
  const fetch = async (cwd: string, remote: string, refspec: string, signal?: AbortSignal) =>
    run(cwd, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--quiet', '--no-tags', '--recurse-submodules=no', remote, refspec], {
      timeout: FETCH_TIMEOUT_MS,
      batchSsh: { sshCommand: await sshCommand(cwd) },
      ...(signal ? { signal } : {}),
    });
  /** The Open in worktree in progress, which Cancel stops (while it fetches; a checkout that started finishes). */
  let opening: AbortController | undefined;
  const listWorktrees = async (cwd: string) => {
    const output = await run(cwd, ['worktree', 'list', '--porcelain', '-z']).catch(() => run(cwd, ['worktree', 'list', '--porcelain']));
    return parseWorktreeList(output);
  };
  const branchExists = (cwd: string, name: string) =>
    run(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { okCodes: [] }).then(
      () => true,
      () => false
    );
  const branchConfig = async (cwd: string, name: string, key: string) =>
    (await run(cwd, ['config', '--get', `branch.${name}.${key}`], { okCodes: [1] }).catch(() => '')).trim() || undefined;
  const branchPr = (cwd: string, name: string) => branchConfig(cwd, name, 'gnosis-pr');
  /** A local branch's marker, upstream and the remote the reader picked for it, when it exists. */
  const branchInfo = async (cwd: string, name: string) => {
    if (!validRefName(name) || !(await branchExists(cwd, name))) return undefined;
    const [pr, upstream, remote] = await Promise.all([
      branchPr(cwd, name),
      run(cwd, ['for-each-ref', '--format=%(upstream:short)', `refs/heads/${name}`]).then((out) => out.trim() || undefined, () => undefined),
      branchConfig(cwd, name, 'gnosis-remote'),
    ]);
    return [name, { ...(pr ? { pr } : {}), ...(upstream ? { upstream } : {}), ...(remote ? { remote } : {}) }] as const;
  };

  /** The clone that answers for a PR: the base repository's, else the head repository's (a fork clone). */
  const cloneFor = (pr: Pick<WorktreePr, 'repo' | 'headRepo'>) => {
    const clones = options.clones();
    const find = (repo: string) => clones.find((entry) => entry.repo.toLowerCase() === repo.toLowerCase());
    return find(pr.repo) ?? find(pr.headRepo);
  };
  const cloneForRepo = (repo: unknown) =>
    typeof repo === 'string' ? options.clones().find((entry) => entry.repo.toLowerCase() === repo.toLowerCase()) : undefined;
  /** The listed worktree's record in the last snapshot. */
  const listedRecord = (repo: string, folder: string) =>
    options.snapshot()
      .repos.find((entry) => entry.repo.toLowerCase() === repo.toLowerCase())
      ?.worktrees.find((worktree) => path.resolve(worktree.path) === folder);

  /**
   * Commits on HEAD (or `ref`) that no remote-tracking ref, no fetched PR head and none of `also` (the PR's head as
   * GitHub reports it, which a squash-merged and pruned branch is on no ref for) has, newest first.
   */
  async function unpushed(cwd: string, ref = 'HEAD', also: readonly string[] = []) {
    const not = ['--not', '--remotes', '--glob=refs/gnosis', ...also];
    const count = Number((await run(cwd, ['rev-list', '--count', ref, ...not]).catch(() => '0')).trim()) || 0;
    if (!count) return { count, list: [] as { sha: string; subject: string }[] };
    const log = await run(cwd, ['log', '--no-show-signature', `-n${LIST_LIMIT}`, '--format=%H%x00%s', ref, ...not]).catch(() => '');
    const list = log
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha, subject = ''] = line.split('\0');
        return { sha, subject };
      });
    return { count, list };
  }

  /** A folder as `git worktree list` reports it, resolved as Local work stores it; the folder itself if not listed. */
  async function listedPathOf(cwd: string, folder: string): Promise<string> {
    const real = await fs.promises.realpath(folder).catch(() => folder);
    for (const worktree of await listWorktrees(cwd).catch(() => [])) {
      const listed = path.resolve(worktree.path);
      if (listed === path.resolve(folder) || (await fs.promises.realpath(listed).catch(() => listed)) === real) return listed;
    }
    return path.resolve(folder);
  }

  /** The PR's head SHA from the renderer, used only when it is a full SHA of a commit this clone has. */
  async function knownCommit(cwd: string, sha: unknown): Promise<string[]> {
    if (typeof sha !== 'string' || !/^[a-f\d]{40}([a-f\d]{24})?$/i.test(sha)) return [];
    const found = (await run(cwd, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], { okCodes: [1] }).catch(() => '')).trim();
    return found.toLowerCase() === sha.toLowerCase() ? [found] : [];
  }

  /**
   * Opens the PR in a worktree. `onPhase` hears each step as it starts (fetching, creating, copying), for the progress
   * the reader sees; a failure names the step it happened in.
   */
  async function open(
    request: { pr?: unknown; remote?: unknown },
    onPhase: (phase: WorktreePhase) => void = () => {}
  ): Promise<OpenWorktreeResult> {
    const pr = validWorktreePr(request?.pr);
    if (!pr) return { status: 'failed', message: 'This PR has no branch Gnosis can check out.' };
    const entry = cloneFor(pr);
    if (!entry) return { status: 'no-clone', repo: pr.repo };
    const cwd = entry.path;
    // One at a time: a second request never aborts the first (it may be past its fetch).
    if (opening) return { status: 'failed', message: 'Another Open in worktree is running. Wait for it, or cancel it.' };
    const controller = new AbortController();
    opening = controller;
    let phase: WorktreePhase | undefined;
    const step = (next: WorktreePhase) => {
      phase = next;
      onPhase(next);
    };
    try {
      const [remotes, worktrees, ...owned] = await Promise.all([
        remotesOf(cwd),
        listWorktrees(cwd),
        ...[pr.headBranch, alternateBranch(pr)].map((name) => branchInfo(cwd, name)),
      ]);
      const branches = new Map(owned.filter((value): value is NonNullable<typeof value> => !!value));
      // A remote picked earlier for this PR's branch is used again rather than asked for.
      const saved = [...branches.values()].find((info) => info.pr === pr.url && info.remote)?.remote;
      const picked = typeof request.remote === 'string' ? request.remote : saved;
      const choice = chooseRemote(remotes, pr, entry.remote, picked);
      if (!choice) return { status: 'choose-remote', repo: isForkPr(pr) ? pr.repo : pr.headRepo, remotes };
      const plan = planCheckout({ pr, tracking: choice.tracking, remote: choice.remote, worktrees, branches });
      if (plan.kind === 'refuse') return { status: 'failed', message: plan.message };
      const opened = { repo: entry.repo, fork: !choice.tracking, copied: [] as string[], skipped: [] as { path: string; reason: string }[] };
      if (plan.kind === 'reuse') {
        await options.refresh();
        return { status: 'opened', ...opened, path: path.resolve(plan.path), branch: plan.branch, created: false };
      }
      // Fetch first: a branch that is not on the remote fails here, before any folder exists. Cancel stops it.
      step('fetching');
      if (choice.tracking)
        await fetch(cwd, choice.remote, `+refs/heads/${pr.headBranch}:refs/remotes/${choice.remote}/${pr.headBranch}`, controller.signal);
      else await fetch(cwd, choice.remote, `+refs/pull/${pr.number}/head:${forkPrRef(pr.number)}`, controller.signal);
      controller.signal.throwIfAborted();
      step('creating');
      const parent = worktreeParent(cwd, entry.worktreeFolder, path);
      await fs.promises.mkdir(parent, { recursive: true });
      const registered = new Set(worktrees.map((worktree) => path.resolve(worktree.path)));
      const folder = chooseWorktreeFolder(parent, branchSlug(plan.branch, `pr-${pr.number}`), (candidate) => exists(candidate) || registered.has(path.resolve(candidate)), (...parts) => path.join(...parts));
      if (!folder) return { status: 'failed', message: `Every folder name for ${plan.branch} in ${parent} is taken.` };
      const add = plan.existing
        ? ['worktree', 'add', folder, plan.branch]
        : plan.fork
          ? ['worktree', 'add', '--no-track', '-b', plan.branch, folder, forkPrRef(pr.number)]
          : ['worktree', 'add', '--track', '-b', plan.branch, folder, `${choice.remote}/${pr.headBranch}`];
      await run(cwd, add, { timeout: CHECKOUT_TIMEOUT_MS });
      // The branch Gnosis made is this PR's: the PR link and Clean up merged find it by this, also for forks.
      if (!plan.existing) await run(cwd, ['config', `branch.${plan.branch}.gnosis-pr`, pr.url]).catch(() => '');
      // A remote the reader picked: kept on the branch, so the PR link fetches from it and nobody is asked again.
      if (!plan.existing && picked && choice.remote === picked && !matchingRemotes(remotes, isForkPr(pr) ? pr.repo : pr.headRepo).length)
        await run(cwd, ['config', `branch.${plan.branch}.gnosis-remote`, picked]).catch(() => '');
      // The folder as `git worktree list` spells it (a symlinked parent resolves there): the key Local work,
      // knownWorktree and the fetch rule all use.
      const listedPath = await listedPathOf(cwd, folder);
      // Just fetched: the PR link's first check counts from here.
      fetchedAt.set(listedPath, now());
      fetchedIn.set(listedPath, refreshes);
      // The worktree exists now: a copy that fails is a skipped file, never a failed open.
      if (entry.setupFiles?.length) step('copying');
      const copies = entry.setupFiles?.length
        ? await copySetupFiles(cwd, folder, entry.setupFiles).catch(() => ({
            copied: [] as string[],
            skipped: (entry.setupFiles ?? []).map((file) => ({ path: file, reason: 'could not be copied' })),
          }))
        : { copied: [], skipped: [] };
      await options.refresh();
      return {
        status: 'opened',
        ...opened,
        ...copies,
        path: listedPath,
        branch: plan.branch,
        created: true,
        ...(entry.setupCommand ? { setupCommand: entry.setupCommand } : {}),
      };
    } catch (error) {
      if (controller.signal.aborted) return { status: 'failed', message: 'Cancelled.', cancelled: true, ...(phase ? { phase } : {}) };
      return { status: 'failed', message: error instanceof Error ? error.message : String(error), ...(phase ? { phase } : {}) };
    } finally {
      if (opening === controller) opening = undefined;
    }
  }

  async function removalCheck(repo: unknown, folderArg: unknown, prHeadSha?: unknown): Promise<WorktreeRemoval> {
    const folder = options.listed(repo, folderArg);
    const entry = cloneForRepo(repo);
    if (!entry) throw new Error('Link a local clone first.');
    const record = listedRecord(entry.repo, folder);
    const base: WorktreeRemoval = {
      repo: entry.repo,
      path: folder,
      ...(record?.branch ? { branch: record.branch } : {}),
      uncommitted: [],
      untracked: [],
      unpushed: [],
      counts: { uncommitted: 0, untracked: 0, unpushed: 0 },
      token: '',
    };
    // The clone's own checkout is never removed, however it is spelled.
    const realFolder = await fs.promises.realpath(folder).catch(() => folder);
    const realClone = await fs.promises.realpath(entry.path).catch(() => entry.path);
    if (record?.main || realFolder === realClone) return { ...base, refusal: 'This is the clone’s main checkout. Gnosis never removes it.' };
    if (record?.locked !== undefined)
      return { ...base, refusal: `This worktree is locked${record.locked ? ` (${record.locked})` : ''}. Unlock it with git worktree unlock first.` };
    // `git worktree remove` refuses a worktree with checked-out submodules, even clean: say so before anything closes.
    const submodules = (await run(folder, ['submodule', 'status']).catch(() => ''))
      .split('\n')
      .filter((line) => line.trim() && !line.startsWith('-'));
    if (submodules.length)
      return {
        ...base,
        refusal: `This worktree has ${submodules.length === 1 ? 'a submodule' : `${submodules.length} submodules`} checked out, and git worktree remove refuses those. Remove it from the terminal (git worktree remove --force) after checking the submodules.`,
      };
    const also = await knownCommit(folder, prHeadSha);
    const [status, commits, head] = await Promise.all([
      run(folder, ['status', '--porcelain=v2', '-z', '--untracked-files=all']),
      unpushed(folder, 'HEAD', also),
      run(folder, ['rev-parse', '--verify', '--quiet', 'HEAD'], { okCodes: [1] }).catch(() => ''),
    ]);
    const files = statusFiles(status);
    // The state a forced removal must match: also the content of tracked changes and each untracked file's size and
    // time, so an edit to a file already listed counts as a change too.
    const [diff, untracked] = await Promise.all([
      run(folder, ['diff', 'HEAD', '--no-ext-diff', '--no-textconv', '--binary'], { timeout: CHECKOUT_TIMEOUT_MS }).catch(() => ''),
      Promise.all(
        files.untracked.map((file) =>
          fs.promises.lstat(path.join(folder, file)).then(
            (stat) => `${file}\0${stat.size}\0${stat.mtimeMs}`,
            () => `${file}\0gone`
          )
        )
      ),
    ]);
    const token = createHash('sha256')
      .update(`${head.trim()}\0${status}\0${commits.list.map((commit) => commit.sha).join(',')}\0${commits.count}\0`)
      .update(diff)
      .update(untracked.join('\n'))
      .digest('hex');
    return {
      ...base,
      uncommitted: files.changed.slice(0, LIST_LIMIT),
      untracked: files.untracked.slice(0, LIST_LIMIT),
      unpushed: commits.list,
      counts: { uncommitted: files.changed.length, untracked: files.untracked.length, unpushed: commits.count },
      token,
    };
  }

  async function remove(
    repo: unknown,
    folderArg: unknown,
    request: { force?: unknown; token?: unknown; prHeadSha?: unknown } = {}
  ): Promise<WorktreeRemoveResult> {
    let removal: WorktreeRemoval;
    try {
      removal = await removalCheck(repo, folderArg, request.prHeadSha);
    } catch (error) {
      return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
    if (removal.refusal) return { status: 'failed', message: removal.refusal };
    const losses = removal.counts.uncommitted + removal.counts.untracked + removal.counts.unpushed;
    // Anything to lose needs the reader's second confirmation of exactly this state. Never a silent --force.
    if (losses && (request.force !== true || request.token !== removal.token)) return { status: 'blocked', removal };
    const entry = cloneForRepo(removal.repo);
    if (!entry) return { status: 'failed', message: 'Link a local clone first.' };
    const closedTerminals = options.closeTerminals?.(removal.path) ?? 0;
    try {
      await run(entry.path, ['worktree', 'remove', ...(losses ? ['--force'] : []), removal.path], { timeout: CHECKOUT_TIMEOUT_MS });
    } catch (error) {
      return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
    fetchedAt.delete(removal.path);
    fetchedIn.delete(removal.path);
    await options.refresh();
    return { status: 'removed', ...(removal.branch ? { branch: removal.branch } : {}), closedTerminals };
  }

  /** Whether a worktree is rebasing or bisecting `branch` (its git dir's rebase-merge, rebase-apply or BISECT_START). */
  async function branchInOperation(worktrees: readonly { path: string; prunable?: string; bare: boolean }[], branch: string) {
    for (const worktree of worktrees) {
      if (worktree.bare || worktree.prunable !== undefined) continue;
      const gitDir = (await run(worktree.path, ['rev-parse', '--absolute-git-dir']).catch(() => '')).trim();
      if (!gitDir) continue;
      const read = (file: string) => fs.promises.readFile(path.join(gitDir, file), 'utf8').then((text) => text.trim(), () => '');
      const [merge, apply, bisect] = await Promise.all([read('rebase-merge/head-name'), read('rebase-apply/head-name'), read('BISECT_START')]);
      if (merge === `refs/heads/${branch}` || apply === `refs/heads/${branch}`) return 'rebased';
      if (bisect === branch || bisect === `refs/heads/${branch}`) return 'bisected';
    }
    return undefined;
  }

  /**
   * Deletes a local branch after its worktree went: only when no worktree has it checked out and every commit on it is
   * on a remote or the PR's fetched head. The tip is checked again as it is deleted (`update-ref -d <ref> <old>`).
   */
  async function deleteBranch(
    repo: unknown,
    branch: unknown,
    prHeadSha?: unknown
  ): Promise<{ status: 'deleted' } | { status: 'kept'; message: string }> {
    const entry = cloneForRepo(repo);
    if (!entry) return { status: 'kept', message: 'Link a local clone first.' };
    if (!validRefName(branch)) return { status: 'kept', message: 'This is not a branch name Gnosis can delete.' };
    const cwd = entry.path;
    const worktrees = await listWorktrees(cwd);
    if (worktrees.some((worktree) => worktree.branch === branch && worktree.prunable === undefined))
      return { status: 'kept', message: `${branch} is checked out in another worktree.` };
    // A rebase or bisect in progress detaches HEAD but still owns the branch: it comes back to it at the end.
    const busy = await branchInOperation(worktrees, branch);
    if (busy) return { status: 'kept', message: `${branch} is being ${busy} in a worktree. Finish that first.` };
    const tip = (await run(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { okCodes: [1] }).catch(() => '')).trim();
    if (!/^[a-f\d]{40,64}$/i.test(tip)) return { status: 'kept', message: `There is no branch named ${branch}.` };
    const left = await unpushed(cwd, tip, await knownCommit(cwd, prHeadSha));
    if (left.count)
      return { status: 'kept', message: `Kept ${branch}: ${left.count === 1 ? '1 commit is' : `${left.count} commits are`} on no remote.` };
    await run(cwd, ['update-ref', '-d', `refs/heads/${branch}`, tip]);
    await run(cwd, ['config', '--remove-section', `branch.${branch}`]).catch(() => '');
    await options.refresh();
    return { status: 'deleted' };
  }

  /** Where the PR's branch is fetched from and compared with, for a listed worktree. */
  async function syncTarget(cwd: string, entry: LocalCloneEntry, pr: WorktreePr, branch?: string) {
    const [remotes, saved] = await Promise.all([
      remotesOf(cwd),
      branch && validRefName(branch) ? branchConfig(cwd, branch, 'gnosis-remote') : Promise.resolve(undefined),
    ]);
    const choice = chooseRemote(remotes, pr, entry.remote, saved);
    if (!choice) return undefined;
    return choice.tracking
      ? { remote: choice.remote, refspec: `+refs/heads/${pr.headBranch}:refs/remotes/${choice.remote}/${pr.headBranch}`, ref: `refs/remotes/${choice.remote}/${pr.headBranch}`, label: `${choice.remote}/${pr.headBranch}`, fork: false }
      : { remote: choice.remote, refspec: `+refs/pull/${pr.number}/head:${forkPrRef(pr.number)}`, ref: forkPrRef(pr.number), label: `PR #${pr.number}`, fork: true };
  }

  /** A merge, rebase, cherry-pick or revert in progress in this worktree. */
  async function operationInProgress(cwd: string) {
    const gitDir = (await run(cwd, ['rev-parse', '--absolute-git-dir']).catch(() => '')).trim();
    if (!gitDir) return true;
    return ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((name) => exists(path.join(gitDir, name)));
  }

  /**
   * How the worktree stands against the PR's branch on GitHub. The branch is fetched on the Local work rule: on the
   * reader's Refresh (`manual`), and on open or focus at most every 10 minutes; a poll never fetches.
   */
  async function sync(repo: unknown, folderArg: unknown, prArg: unknown, reason: unknown): Promise<WorktreeSync> {
    const folder = options.listed(repo, folderArg);
    const pr = validWorktreePr(prArg);
    const entry = cloneForRepo(repo);
    const unknown: WorktreeSync = { state: 'unknown', ahead: 0, behind: 0, canPull: false, checkedAt: now() };
    if (!pr || !entry) return unknown;
    const target = await syncTarget(entry.path, entry, pr, listedRecord(entry.repo, folder)?.branch);
    if (!target) return unknown;
    // Due on the reader's Refresh (and the first check after one), and on open or focus once the interval passed.
    const due =
      reason === 'manual' ||
      (fetchedIn.get(folder) ?? -1) < refreshes ||
      ((reason === 'open' || reason === 'focus') && now() - (fetchedAt.get(folder) ?? -Infinity) >= fetchInterval);
    if (due) {
      fetchedAt.set(folder, now());
      fetchedIn.set(folder, refreshes);
      try {
        await fetch(entry.path, target.remote, target.refspec);
        fetchErrors.delete(folder);
      } catch (error) {
        fetchErrors.set(folder, error instanceof Error ? error.message : String(error));
      }
    }
    const fetchError = fetchErrors.get(folder);
    const sha = (await run(folder, ['rev-parse', '--verify', '--quiet', `${target.ref}^{commit}`], { okCodes: [1] }).catch(() => '')).trim();
    const forkWithoutRemote = target.fork || undefined;
    if (!sha) return { ...unknown, ...(fetchError ? { fetchError } : {}), ...(forkWithoutRemote ? { forkWithoutRemote } : {}) };
    const [counts, status] = await Promise.all([
      run(folder, ['rev-list', '--left-right', '--count', `${sha}...HEAD`]),
      run(folder, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']),
    ]);
    const sides = parseLeftRight(counts);
    if (!sides) return unknown;
    const files = statusFiles(status);
    const head = parseStatus(status);
    const incoming = sides.behind
      ? (await run(folder, ['diff', '--name-only', '-z', '--no-renames', 'HEAD', sha]).catch(() => '')).split('\0').filter(Boolean)
      : [];
    const busy = files.conflicted > 0 || (sides.behind > 0 && (await operationInProgress(folder)));
    const plan = pullPlan({ ahead: sides.ahead, behind: sides.behind, onBranch: !!head.branch, busy, dirty: [...files.changed, ...files.untracked], incoming });
    return {
      ...plan,
      ahead: sides.ahead,
      behind: sides.behind,
      target: sha,
      targetRef: target.label,
      checkedAt: now(),
      ...(fetchError ? { fetchError } : {}),
      ...(forkWithoutRemote ? { forkWithoutRemote } : {}),
    };
  }

  /** Pull: fast-forward to the commit the reader saw, and only when the check still allows it. */
  async function pull(repo: unknown, folderArg: unknown, prArg: unknown, expected: unknown): Promise<WorktreeSync> {
    const folder = options.listed(repo, folderArg);
    const current = await sync(repo, folder, prArg, 'poll');
    if (!current.canPull) throw new Error(current.reason ?? 'There is nothing to pull.');
    if (typeof expected !== 'string' || current.target !== expected)
      throw new Error('The PR’s branch moved since Gnosis checked. Look again, then pull.');
    await run(folder, ['merge', '--ff-only', '--no-edit', current.target], { timeout: CHECKOUT_TIMEOUT_MS });
    await options.refresh();
    return sync(repo, folder, prArg, 'poll');
  }

  /**
   * Adds a fork PR's head repository as a remote and makes the branch track it, so the reader can push from their own
   * terminal. Only when GitHub says the author allows maintainer edits (`maintainerCanModify`, asked again here), and only
   * for a branch Gnosis made for this PR.
   */
  async function addForkRemote(repo: unknown, folderArg: unknown, prArg: unknown, maintainerCanModify: (url: string) => Promise<boolean>) {
    const folder = options.listed(repo, folderArg);
    const pr = validWorktreePr(prArg);
    const entry = cloneForRepo(repo);
    if (!pr || !entry || !isForkPr(pr)) throw new Error('This PR is not from a fork.');
    if (pr.headRepoUnknown) throw new Error('The fork this PR came from was deleted, so there is no remote to add.');
    if (!(await maintainerCanModify(pr.url))) throw new Error('GitHub says the author doesn’t allow edits from maintainers.');
    const branch = listedRecord(entry.repo, folder)?.branch;
    if (!branch || (await branchPr(entry.path, branch)) !== pr.url) throw new Error('Gnosis adds the fork only for a branch it made for this PR.');
    const remotes = await remotesOf(entry.path);
    let name = matchingRemotes(remotes, pr.headRepo)[0];
    if (!name) {
      const owner = pr.headRepo.split('/')[0].replace(/[^\w.-]/g, '-').replace(/^[-.]+/, '') || 'fork';
      name = [owner, `${owner}-fork`, ...Array.from({ length: 8 }, (_, i) => `${owner}-fork-${i + 2}`)].find(
        (candidate) => validRefName(candidate) && !remotes.some((remote) => remote.name === candidate)
      ) ?? '';
      if (!name) throw new Error('Every remote name for this fork is taken.');
      const like = remotes.find((remote) => remote.name === entry.remote)?.url;
      await run(entry.path, ['remote', 'add', name, repositoryUrl(pr.headRepo, like)]);
    }
    await fetch(entry.path, name, `+refs/heads/${pr.headBranch}:refs/remotes/${name}/${pr.headBranch}`);
    await run(entry.path, ['branch', `--set-upstream-to=${name}/${pr.headBranch}`, branch]);
    await options.refresh();
    return { remote: name };
  }

  /** The setup command the clone's lockfile suggests, from the names at its root only. */
  async function setupSuggestion(repo: unknown): Promise<string | undefined> {
    const entry = cloneForRepo(repo);
    if (!entry) return undefined;
    const names = await fs.promises.readdir(entry.path).catch(() => [] as string[]);
    return suggestSetupCommand(names);
  }

  return {
    open,
    /** Cancel: stops the fetch of the Open in worktree in progress. */
    cancelOpen() {
      opening?.abort();
    },
    removalCheck,
    remove,
    deleteBranch,
    sync,
    pull,
    addForkRemote,
    setupSuggestion,
    /** The reader's Refresh in Local work: the next check of each PR branch fetches. */
    refreshed() {
      refreshes++;
    },
    /** The saved setup command of the clone that lists this worktree, for the terminal to run. */
    setupCommand(repo: unknown, folderArg: unknown): { folder: string; command: string } | undefined {
      const folder = options.listed(repo, folderArg);
      const command = cloneForRepo(repo)?.setupCommand;
      return command ? { folder, command } : undefined;
    },
  };
}
export type PrWorktreeService = ReturnType<typeof createPrWorktreeService>;

/**
 * `git clone` into a folder that does not exist yet, with Git's progress lines passed on. No prompts (a private
 * repository needs a credential helper or SSH), no inherited GIT_DIR, tracked so quitting stops it.
 */
export function cloneRepository(
  url: string,
  folder: string,
  onProgress: (text: string) => void,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (exists(folder)) {
      reject(new Error(`${folder} exists already. Choose another folder.`));
      return;
    }
    const child = spawn('git', ['clone', '--progress', '--', url, folder], {
      env: localGitEnvironment({}),
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    childProcesses.trackChild(child);
    let last = '';
    const timer = setTimeout(() => child.kill(), options.timeoutMs ?? CLONE_TIMEOUT_MS);
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      for (const line of chunk.split(/[\r\n]+/)) {
        if (!line.trim()) continue;
        last = line.trim();
        const progress = cloneProgress(line);
        if (progress) onProgress(progress);
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(last || 'git clone failed.'));
    });
  });
}
