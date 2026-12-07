import fs from 'node:fs/promises';
import path from 'node:path';
import {
  STORES_DIRECTORY,
  STORE_CONFIG,
  conflictStoreDirectory,
  conflictStoreRemote,
  createStoreLocks,
  promisorRemoteConfig,
  runStoreGit,
  shallowFetchArgs,
} from './conflict-object-store';
import { ResearchToolError, type ResearchGit } from '../lib/research-tools';
import { isConflictProcessTimeout } from './conflict-process';

/**
 * Research clones: one bare partial clone per account and repository, laid out like the conflict object stores
 * (src/conflict-object-store.ts) and fetched the same way: the PR's two commits and their trees, no history, file
 * contents on demand. They live under their own root, so evicting one never breaks a conflict session that borrows
 * from a store. Together they stay under a disk cap; the least recently used clone goes first.
 */

/** Total disk the research clones may use. */
export const RESEARCH_CLONE_CAP = 5 * 1024 * 1024 * 1024;
/** How long a clone may take to become ready. Research never blocks an explanation: after this it is skipped. */
export const RESEARCH_CLONE_TIMEOUT = 45_000;
/** Touched on every use; its time orders eviction. */
const USED_FILE = 'gnosis-research-used';
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[A-Za-z0-9_.-]+$/;

export type ResearchRepoState =
  | {
      status: 'ready';
      /** The bare repository. */
      gitDir: string;
      repo: string;
      baseSha: string;
      headSha: string;
      /** Git in this clone, with GitHub credentials for on-demand fetches. */
      git: ResearchGit;
      /** Fetches missing file contents in one request. */
      prefetch: (oids: string[]) => Promise<void>;
      /** Keeps the clone from eviction until called. */
      release: () => void;
    }
  | { status: 'unavailable'; reason: string };

export interface ResearchReposDeps {
  /** The root folder of all research clones. */
  directory: () => string;
  /** The signed-in account (clones are kept per account) and its token. The token never leaves the main process. */
  context: () => { account: string; token: string };
  /** Tests fetch from local repositories. */
  remote?: (repo: string) => string;
  /** The disk cap, read on each eviction (RESEARCH_CLONE_CAP by default). */
  capBytes?: () => number;
  timeoutMs?: number;
  /** How long one Git command of a research tool may run (60 s by default). */
  toolTimeoutMs?: number;
}

const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false
  );

/** Bytes a folder holds, counting each file once. */
async function folderSize(folder: string): Promise<number> {
  let total = 0;
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) total += await folderSize(full);
    else if (entry.isFile()) total += (await fs.stat(full).catch(() => undefined))?.size ?? 0;
  }
  return total;
}

export function createResearchRepos(deps: ResearchReposDeps) {
  const withStore = createStoreLocks();
  /** Clones a run is using, by folder, with how many runs use each. */
  const active = new Map<string, number>();
  const cap = () => deps.capBytes?.() ?? RESEARCH_CLONE_CAP;
  /** The folder of every clone: conflictStoreDirectory puts each in STORES_DIRECTORY. */
  const root = () => path.join(deps.directory(), STORES_DIRECTORY);
  const remote = (repo: string) => deps.remote?.(repo) ?? `https://github.com/${repo}.git`;

  const run = (gitDir: string, token: string, signal: AbortSignal, timeout = 60_000): ResearchGit => {
    return (args, options = {}) =>
      runStoreGit(gitDir, args, signal, {
        token,
        input: options.input,
        allowed: options.allowed,
        lazyFetch: options.lazyFetch,
        maxBytes: options.maxBytes,
        records: options.records,
        allowFile: !!deps.remote,
        timeout,
      });
  };

  async function touch(gitDir: string) {
    const now = new Date();
    await fs.utimes(path.join(gitDir, USED_FILE), now, now).catch(() => fs.writeFile(path.join(gitDir, USED_FILE), ''));
  }

  /** Every clone folder with its last use, oldest first. */
  async function clones() {
    const folders = await fs.readdir(root(), { withFileTypes: true }).catch(() => []);
    const listed = await Promise.all(
      folders
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const folder = path.join(root(), entry.name);
          const used = (await fs.stat(path.join(folder, USED_FILE)).catch(() => undefined))?.mtimeMs ?? 0;
          return { folder, used };
        })
    );
    return listed.sort((a, b) => a.used - b.used);
  }

  /** The disk the research clones use, in bytes. */
  async function size() {
    let total = 0;
    for (const { folder } of await clones()) total += await folderSize(folder);
    return total;
  }

  /** Removes the least recently used clones not in use until the total is under the cap. */
  async function evict() {
    const listed = await clones();
    const sizes = new Map<string, number>();
    for (const { folder } of listed) sizes.set(folder, await folderSize(folder));
    let total = [...sizes.values()].reduce((sum, value) => sum + value, 0);
    const removed: string[] = [];
    for (const { folder } of listed) {
      if (total <= cap()) break;
      if (active.has(folder)) continue;
      await withStore(folder, () => fs.rm(folder, { recursive: true, force: true }));
      total -= sizes.get(folder) ?? 0;
      removed.push(folder);
    }
    return removed;
  }

  /** Removes every clone no run is using (Settings' Clear). */
  async function clear() {
    for (const { folder } of await clones())
      if (!active.has(folder)) await withStore(folder, () => fs.rm(folder, { recursive: true, force: true }));
  }

  function hold(gitDir: string) {
    active.set(gitDir, (active.get(gitDir) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (active.get(gitDir) ?? 1) - 1;
      if (count > 0) active.set(gitDir, count);
      else active.delete(gitDir);
    };
  }

  /** Makes the clone hold `shas`; true when it fetched anything. */
  async function prepare(gitDir: string, repo: string, shas: string[], token: string, signal: AbortSignal) {
    const git = run(gitDir, token, signal);
    let fetched = false;
    await withStore(gitDir, async () => {
      await fs.mkdir(gitDir, { recursive: true, mode: 0o700 });
      if (!(await exists(path.join(gitDir, 'HEAD')))) {
        await git(['init', '--bare', '.']);
        for (const [key, value] of STORE_CONFIG) await git(['config', key, value]);
      }
      const name = conflictStoreRemote(repo);
      for (const [key, value] of promisorRemoteConfig(name, remote(repo))) await git(['config', key, value]);
      const present = async (sha: string) =>
        (await git(['cat-file', '-e', `${sha}^{tree}`], { allowed: [0, 1, 128], lazyFetch: false })).code === 0;
      const missing: string[] = [];
      for (const sha of shas) if (!(await present(sha))) missing.push(sha);
      if (missing.length) {
        await git(shallowFetchArgs(name, missing));
        fetched = true;
        for (const sha of missing) if (!(await present(sha))) throw new Error(`GitHub did not send ${sha}.`);
      }
      // Pinned, so nothing that prunes unreachable objects removes them.
      await git(['update-ref', '--stdin'], {
        input: shas.map((sha) => `update refs/gnosis-research/${sha} ${sha}\n`).join(''),
      });
    });
    await touch(gitDir);
    return fetched;
  }

  /**
   * A clone with the PR's base and head commits, ready for the research tools; or 'unavailable' with a reason when
   * it is not ready within the time limit, the input is invalid, or Git fails. Never throws.
   */
  async function ensureResearchRepo(
    owner: string,
    repo: string,
    baseSha: string,
    headSha: string,
    signal?: AbortSignal,
    /** `evict: false` never removes other clones (the citation check's reads). */
    options: { evict?: boolean } = {}
  ): Promise<ResearchRepoState> {
    if (!NAME.test(owner) || !NAME.test(repo)) return { status: 'unavailable', reason: 'Invalid GitHub repository.' };
    if (!SHA.test(baseSha) || !SHA.test(headSha))
      return { status: 'unavailable', reason: 'The PR’s commits are not full SHAs.' };
    const { account, token } = deps.context();
    if (!account) return { status: 'unavailable', reason: 'Not signed in to GitHub.' };
    // Before the hold: a cancelled call must not keep the clone from eviction.
    if (signal?.aborted) return { status: 'unavailable', reason: 'Research was cancelled.' };
    const full = `${owner}/${repo}`;
    const gitDir = conflictStoreDirectory(deps.directory(), account, full);
    const release = hold(gitDir);
    const controller = new AbortController();
    const forward = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', forward, { once: true });
    const limit = deps.timeoutMs ?? RESEARCH_CLONE_TIMEOUT;
    let fetched = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        controller.abort(new Error('timeout'));
        resolve('timeout');
      }, limit);
    });
    try {
      const preparing = prepare(gitDir, full, [...new Set([baseSha, headSha])], token, controller.signal);
      // After a timeout the stopped preparation still rejects; nothing waits for it then.
      preparing.catch(() => {});
      const outcome = await Promise.race([preparing.then((added) => (added ? 'fetched' : 'ready')), timeout]);
      if (outcome === 'timeout') {
        release();
        return {
          status: 'unavailable',
          reason: `The research clone was not ready within ${Math.round(limit / 1000)} seconds.`,
        };
      }
      fetched = outcome === 'fetched';
    } catch (error) {
      release();
      if (signal?.aborted) return { status: 'unavailable', reason: 'Research was cancelled.' };
      const message = error instanceof Error ? error.message : String(error);
      return { status: 'unavailable', reason: `The research clone could not be prepared. ${message.slice(0, 300)}` };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    }
    // Over the cap: the oldest clones not in use go. This one is in use, so it stays. Only after a fetch added data,
    // and never for the citation check's reads.
    if (fetched && options.evict !== false)
      await evict().catch((error: unknown) => console.warn('[research] Could not evict old clones.', error));
    const toolController = new AbortController();
    const toolGit = run(gitDir, token, toolController.signal, deps.toolTimeoutMs);
    /** A tool's Git command that runs out of time is a refusal the researcher can act on. */
    const git: ResearchGit = (args, options) =>
      toolGit(args, options).catch((error: unknown) => {
        throw isConflictProcessTimeout(error)
          ? new ResearchToolError('This is too large to search in time; pass paths.')
          : error;
      });
    const name = conflictStoreRemote(full);
    return {
      status: 'ready',
      gitDir,
      repo: full,
      baseSha,
      headSha,
      git: async (args, options) => {
        await touch(gitDir);
        return git(args, options);
      },
      prefetch: async (oids) => {
        if (!oids.length) return;
        await git(
          [
            '-c',
            'fetch.negotiationAlgorithm=noop',
            'fetch',
            '--no-tags',
            '--no-write-fetch-head',
            '--recurse-submodules=no',
            '--filter=blob:none',
            '--stdin',
            name,
          ],
          { input: oids.join('\n') + '\n' }
        );
      },
      release: () => {
        toolController.abort();
        release();
      },
    };
  }

  return { ensureResearchRepo, size, clear, evict };
}

export type ResearchRepos = ReturnType<typeof createResearchRepos>;
