import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EMPTY_TREE, parseGitHubRemote, parseNumstat, parseRawDiff, splitPatches } from '../lib/local-clone';
import { createLimiter, runLocalGit, runLocalGitBuffer, type LocalGitRunner } from '../lib/local-work-git';
import { parseLeftRight } from '../lib/local-work';
import {
  LOCAL_FILE_LIMIT,
  describeBase,
  validRefName,
  type LocalBase,
  type LocalChanges,
  type LocalChangesRequest,
  type LocalWorkBases,
} from '../lib/local-work-base';
import { worktreeUrl } from '../lib/local-url';
import { imageMimeType } from '../lib/review-images';
import { parseLfsPointer } from '../lib/git-lfs';
import type { PrChangeFile, PrFileContents, PrFileRequest, PrFileSide } from '../lib/pr-changes';
import type { PrMetadata } from '../lib/types';

/**
 * Reads a worktree's changes for a `local` subject (docs/local-work.md, phase 2): a PR-shaped inventory
 * (`PrChanges`) so Changes renders it through the same components as a PR's, and each file's two sides on demand.
 *
 * - The after side is the working tree. Each changed file's head side is its content hash (`git hash-object`, no
 *   write): Viewed keys on it (`changeId`), so a file opens again when edited and stays Viewed when committed unchanged.
 * - Fail closed: a file read checks the bytes on disk still hash to what the inventory listed, and errors otherwise
 *   ("changed on disk"); nothing shows content the list did not.
 * - Nothing here writes to the repository: no index refresh, no objects, no refs.
 */
const NULL_BLOB = '0'.repeat(40);
const PATCH_ARGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--inter-hunk-context=1', '-M'];
/** Untracked files larger than this list without a patch: their diff loads (or refuses) when opened. */
const UNTRACKED_PATCH_BYTES = 1_000_000;
/** The patch Git writes for a new text file: every line added. None for an empty, binary or non-UTF-8 file. */
export function newFilePatch(bytes: Buffer): { patch?: string; additions: number } {
  if (!bytes.length || bytes.includes(0)) return { additions: 0 };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { additions: 0 };
  }
  const endsWithNewline = text.endsWith('\n');
  const lines = (endsWithNewline ? text.slice(0, -1) : text).split('\n');
  const body = lines.map((line) => `+${line}`).join('\n');
  return {
    patch: `@@ -0,0 +1${lines.length === 1 ? '' : `,${lines.length}`} @@\n${body}${endsWithNewline ? '' : '\n\\ No newline at end of file'}`,
    additions: lines.length,
  };
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sha1 = (value: unknown) => createHash('sha1').update(JSON.stringify(value)).digest('hex');
/** The Git blob SHA of a working-tree path's raw bytes: a symlink's target, a file's contents (streamed). */
export async function hashWorktreeFile(file: string): Promise<string | undefined> {
  const stat = await fs.lstat(file).catch(() => undefined);
  if (stat?.isSymbolicLink()) {
    const target = await fs.readlink(file, { encoding: 'buffer' }).catch(() => undefined);
    return target && blobSha(target);
  }
  if (!stat?.isFile()) return undefined;
  const digest = createHash('sha1').update(`blob ${stat.size}\0`);
  try {
    const handle = await fs.open(file, 'r');
    try {
      let read = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        digest.update(chunk as Buffer);
        read += (chunk as Buffer).length;
      }
      // Changed size while reading: not the file the header promised.
      if (read !== stat.size) return undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
  return digest.digest('hex');
}
/** Git's blob SHA of these bytes. */
export const blobSha = (bytes: Buffer) =>
  createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

export interface LocalStatusFingerprint {
  state: string;
  head?: string;
}

export function createLocalWorkChanges(
  options: {
    git?: LocalGitRunner;
    readBlob?: typeof runLocalGitBuffer;
    timeoutMs?: number;
    concurrency?: number;
    fileLimit?: number;
  } = {}
) {
  const git = options.git ?? runLocalGit;
  const readBlob = options.readBlob ?? runLocalGitBuffer;
  const fileLimit = options.fileLimit ?? LOCAL_FILE_LIMIT;
  const timeout = options.timeoutMs ?? 60_000;
  const limit = createLimiter(options.concurrency ?? 6);
  /** The inventories read, by url and revision, so file reads pin exactly what the list showed. */
  const snapshots = new Map<string, LocalChanges>();
  /** When each kept list's read started: the newest start wins. */
  const snapshotOrder = new Map<string, number>();
  let reads = 0;
  /** Working-tree file reads at once, so 3,000 untracked files never run out of file descriptors. */
  const files_ = createLimiter(16);
  const run = (cwd: string, args: string[], okCodes?: number[]) =>
    limit(() => git(cwd, args, { timeout, okCodes, maxBuffer: 512 * 1024 * 1024 }));
  const tryRun = (cwd: string, args: string[]) =>
    run(cwd, args).then(
      (value) => value,
      () => undefined
    );

  async function headOf(cwd: string) {
    return (await tryRun(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']))?.trim() || undefined;
  }
  async function branchOf(cwd: string) {
    return (await tryRun(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']))?.trim() || undefined;
  }
  async function remoteOf(cwd: string, branch: string | undefined) {
    const configured = branch && (await tryRun(cwd, ['config', '--get', `branch.${branch}.remote`]))?.trim();
    if (configured && configured !== '.') return configured;
    const remotes = (await tryRun(cwd, ['remote']))?.split('\n').filter(Boolean) ?? [];
    return remotes.includes('origin') ? 'origin' : remotes[0];
  }
  async function defaultRef(cwd: string, remote: string | undefined) {
    if (!remote) return undefined;
    const head = (await tryRun(cwd, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]))?.trim();
    if (head) return head;
    for (const name of ['main', 'master', 'trunk', 'develop'])
      if (await tryRun(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${name}^{commit}`]))
        return `${remote}/${name}`;
    return undefined;
  }
  /** The remotes whose URL is this GitHub repository. */
  async function remotesFor(cwd: string, repo: string) {
    const listed = (await tryRun(cwd, ['config', '--get-regexp', '^remote\\..*\\.url$'])) ?? '';
    return listed
      .split('\n')
      .map((line) => /^remote\.(.+)\.url (.+)$/.exec(line))
      .filter(
        (match): match is RegExpExecArray =>
          !!match && parseGitHubRemote(match[2])?.toLowerCase() === repo.toLowerCase()
      )
      .map((match) => match[1]);
  }
  const commitOf = async (cwd: string, ref: string) =>
    (await tryRun(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))?.trim() || undefined;
  const mergeBase = async (cwd: string, ref: string) =>
    (await tryRun(cwd, ['merge-base', ref, 'HEAD']))?.trim() || undefined;

  /**
   * The commit Branch scope starts from, and its label. A base that cannot be resolved falls back to the default
   * branch, then to HEAD (only uncommitted work), and says so.
   */
  async function resolveFrom(cwd: string, base: LocalBase, head: string | undefined, remote: string | undefined) {
    const warnings: string[] = [];
    const fallback = await defaultRef(cwd, remote);
    if (!head) return { from: EMPTY_TREE, label: 'the empty tree', warnings, defaultBranch: fallback };
    if (base.kind === 'commit') {
      const sha = await commitOf(cwd, base.sha);
      if (sha) return { from: sha, label: describeBase(base), warnings, defaultBranch: fallback };
      warnings.push(`Commit ${base.sha.slice(0, 7)} is not in this clone. Showing changes since the default branch.`);
    } else if (base.kind === 'pr') {
      // The PR's base repository's remote first: in a fork clone, `origin/main` is the fork's, often behind. Then the
      // PR's base commit, then the branch's own remote.
      const baseRepo = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\//.exec(base.url)?.[1];
      const refs = [
        ...(baseRepo ? (await remotesFor(cwd, baseRepo)).map((name) => `${name}/${base.branch}`) : []),
        ...(base.sha ? [base.sha] : []),
        remote ? `${remote}/${base.branch}` : base.branch,
      ];
      let from: string | undefined;
      for (const ref of refs) {
        from = (await commitOf(cwd, ref)) && (await mergeBase(cwd, ref));
        if (from) break;
      }
      if (from) return { from, label: describeBase(base), warnings, defaultBranch: fallback };
      warnings.push(
        `The PR’s base ${base.branch} is not in this clone. Fetch it to compare against it. Showing changes since the default branch.`
      );
    } else if (base.kind === 'branch') {
      const from = (await commitOf(cwd, base.ref)) && (await mergeBase(cwd, base.ref));
      if (from) return { from, label: base.ref, warnings, defaultBranch: fallback };
      warnings.push(`${base.ref} is not in this clone. Showing changes since the default branch.`);
    }
    const from = fallback && (await mergeBase(cwd, fallback));
    if (from) return { from, label: fallback, warnings, defaultBranch: fallback };
    warnings.push('This clone has no default branch to compare against. Showing uncommitted changes only.');
    return { from: head, label: 'HEAD', warnings, defaultBranch: fallback };
  }

  /**
   * A cheap description of the working tree: HEAD, `git status` with every untracked file, and each listed file's
   * size and modification time. Editing an already-modified file changes it; reading it writes nothing.
   */
  async function fingerprint(cwd: string): Promise<LocalStatusFingerprint> {
    const [head, status] = await Promise.all([
      headOf(cwd),
      run(cwd, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=dirty']),
    ]);
    const fields = status.split('\0');
    const paths: string[] = [];
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      if (!field) continue;
      if (field[0] === '1') paths.push(field.split(' ').slice(8).join(' '));
      else if (field[0] === '2') {
        paths.push(field.split(' ').slice(9).join(' '));
        i++;
      } else if (field[0] === 'u') paths.push(field.split(' ').slice(10).join(' '));
      else if (field[0] === '?') paths.push(field.slice(2));
    }
    const stats = await Promise.all(
      paths.map((file) =>
        fs.lstat(path.join(cwd, file)).then(
          (stat) => `${stat.size}:${stat.mtimeMs}`,
          () => 'gone'
        )
      )
    );
    return { state: hash([head ?? null, status, stats]), head };
  }

  /**
   * Each working-tree file's content hash: the Git blob SHA of its raw bytes (a symlink's of its target), hashed here.
   * No Git process and no `.gitattributes` filters (a clean filter such as Git LFS would copy files into the
   * repository). Every working-tree file is pinned this way, in the list and in the read check alike. A path that
   * cannot be read (gone, a folder, no permission) has no entry: callers treat it as unpinned.
   */
  async function hashFiles(cwd: string, files: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    await Promise.all(
      files.map((file) =>
        files_(async () => {
          const sha = await hashWorktreeFile(path.join(cwd, file));
          if (sha) result.set(file, sha);
        })
      )
    );
    return result;
  }

  /** A new file's patch, made here rather than with one `git diff --no-index` per file. None for binary or large files. */
  async function untrackedPatch(
    cwd: string,
    file: string
  ): Promise<{ patch?: string; additions: number; unreadable?: true }> {
    return files_(async () => {
      try {
        const stat = await fs.lstat(path.join(cwd, file));
        if (!stat.isFile() || stat.size > UNTRACKED_PATCH_BYTES) return { additions: 0 };
        return newFilePatch(await fs.readFile(path.join(cwd, file)));
      } catch {
        // Listed but unreadable (too many open files, permissions, gone): it lists unpinned and refuses to open.
        return { additions: 0, unreadable: true };
      }
    });
  }

  async function read(request: LocalChangesRequest): Promise<LocalChanges> {
    const order = ++reads;
    const cwd = path.resolve(request.path);
    const [head, branch, before] = await Promise.all([headOf(cwd), branchOf(cwd), fingerprint(cwd)]);
    const remote = await remoteOf(cwd, branch);
    const resolved =
      request.scope === 'uncommitted'
        ? {
            from: head ?? EMPTY_TREE,
            label: head ? 'HEAD' : 'the empty tree',
            warnings: [] as string[],
            defaultBranch: undefined,
          }
        : await resolveFrom(cwd, request.base, head, remote);
    const { from } = resolved;
    const diffBase = ['diff', '--ignore-submodules=dirty', ...PATCH_ARGS];
    const [raw, numstat, patches, untrackedList] = await Promise.all([
      run(cwd, [...diffBase, '-z', '--raw', '--no-abbrev', from]),
      run(cwd, [...diffBase, '-z', '--numstat', from]),
      run(cwd, [...diffBase, '-p', from]),
      run(cwd, ['ls-files', '-z', '--others', '--exclude-standard']),
    ]);
    const entries = parseRawDiff(raw);
    const stats = parseNumstat(numstat);
    const sections = splitPatches(patches);
    const aligned = sections.length === entries.reduce((total, entry) => total + (entry.status === 'T' ? 2 : 1), 0);
    // A nested repository lists as a folder (`nested/`): it is not a file of this worktree.
    const untracked = untrackedList.split('\0').filter((file) => file && !file.endsWith('/'));
    const total = entries.length + untracked.length;
    // The same limit as a PR's file list: tracked changes first, then untracked files, in Git's order.
    const keptEntries = entries.slice(0, fileLimit);
    const keptUntracked = untracked.slice(0, Math.max(0, fileLimit - keptEntries.length));
    // Every working-tree side is hashed from its raw bytes, also where Git reports the index's blob: a filtered file's
    // blob (CRLF, LFS pointer) is not its bytes on disk, and the read check hashes the bytes.
    const present = keptEntries.filter((entry) => entry.status[0] !== 'D').map((entry) => entry.path);
    const hashes = await hashFiles(cwd, [...present, ...keptUntracked]);
    const files: PrChangeFile[] = [];
    let section = 0;
    for (const entry of keptEntries) {
      const letter = entry.status[0];
      const patch = !aligned || letter === 'T' ? undefined : sections[section];
      section += letter === 'T' ? 2 : 1;
      const status =
        letter === 'A' || letter === 'C'
          ? 'added'
          : letter === 'D'
            ? 'deleted'
            : letter === 'R'
              ? 'renamed'
              : letter === 'M' || letter === 'T'
                ? 'modified'
                : undefined;
      if (!status) continue;
      const after = status === 'deleted' ? undefined : hashes.get(entry.path);
      // A file Git could not hash cannot be pinned: it lists, and opening it reads what is on disk now.
      files.push({
        path: entry.path,
        ...(entry.previousPath && status === 'renamed' ? { previousPath: entry.previousPath } : {}),
        status,
        additions: stats.get(entry.path)?.additions ?? 0,
        deletions: stats.get(entry.path)?.deletions ?? 0,
        ...(patch !== undefined ? { patch } : {}),
        ...(after ? { blobSha: after } : {}),
        // Unpinned (Git could not hash it): a fresh id, so no Viewed mark ever sticks to unchecked content.
        changeId: hash([
          entry.path,
          entry.previousPath ?? null,
          status,
          entry.oldBlob,
          status === 'deleted' ? null : (after ?? `unpinned:${Date.now()}:${Math.random()}`),
        ]),
      });
    }
    const untrackedFiles = await Promise.all(
      keptUntracked.map(async (file): Promise<PrChangeFile> => {
        const { patch, additions, unreadable } = await untrackedPatch(cwd, file);
        const after = unreadable ? undefined : hashes.get(file);
        return {
          path: file,
          status: 'added',
          additions,
          deletions: 0,
          ...(patch !== undefined ? { patch } : {}),
          ...(after ? { blobSha: after } : {}),
          changeId: hash([file, null, 'added', NULL_BLOB, after ?? `unpinned:${Date.now()}:${Math.random()}`]),
        };
      })
    );
    files.push(...untrackedFiles);
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    // The diff took a while: a working tree that moved meanwhile is reported as changed on disk at once.
    const after = await fingerprint(cwd);
    // Stable for HEAD and the base: content lives in each file's changeId, so a refresh after an edit re-aliases only
    // the files that changed. The renderer forgets its cached contents for this url on every refresh.
    const headSha = sha1([head ?? null, from]);
    const now = new Date().toISOString();
    const label = branch ?? path.basename(cwd);
    const url = worktreeUrl(cwd);
    const metadata: PrMetadata = {
      title: label,
      description: '',
      author: '',
      baseBranch: resolved.label,
      headBranch: branch ?? (head ? head.slice(0, 7) : 'HEAD'),
      baseSha: from,
      headSha,
      headRepo: request.repo,
      baseRepo: request.repo,
      merged: false,
      state: 'open',
      createdAt: now,
      updatedAt: now,
      url,
      labels: [],
      mergeable: null,
      isDraft: false,
      commitCount:
        head && from !== head
          ? Number((await tryRun(cwd, ['rev-list', '--count', `${from}..${head}`]))?.trim()) || 0
          : 0,
      requestedReviewers: [],
      requestedTeams: [],
      mergeableState: null,
      autoMerge: null,
      milestone: null,
      changedFileCount: total,
    };
    const value: LocalChanges = {
      version: 1,
      url,
      metadata,
      comparisonBase: from,
      fetchedAt: Date.now(),
      files,
      ...(total > files.length ? { filesTruncated: true } : {}),
      local: {
        repo: request.repo,
        path: cwd,
        scope: request.scope,
        base: request.base,
        baseLabel: resolved.label,
        from,
        ...(head ? { head } : {}),
        ...(branch ? { branch } : {}),
        // Moved during the read: the state recorded is the one before, so the next check reports the change, and
        // `moved` says so at once. Explanations refuse a moved list.
        state: before.state === after.state ? after.state : before.state,
        ...(before.state !== after.state ? { moved: true as const } : {}),
        totalFiles: total,
        warnings: resolved.warnings,
        untracked: keptUntracked,
      },
    };
    // A slower read that started earlier never replaces a newer one's list at the same revision.
    const key = `${url}\u0000${from}\u0000${headSha}`;
    if ((snapshotOrder.get(key) ?? -1) > order) return value;
    // Delete first, so a list read again moves to the end: the eviction below drops the least recently read.
    snapshotOrder.delete(key);
    snapshots.delete(key);
    snapshotOrder.set(key, order);
    snapshots.set(key, value);
    // Keep the last few per worktree: an open view's reads, and the one before a refresh.
    const mine = [...snapshots.keys()].filter((key) => key.startsWith(`${url}\u0000`));
    for (const old of mine.slice(0, Math.max(0, mine.length - 4))) {
      snapshots.delete(old);
      snapshotOrder.delete(old);
    }
    return value;
  }

  function sideFrom(bytes: Buffer, file: string): PrFileSide {
    const pointer = bytes.length < 1024 ? parseLfsPointer(bytes.toString('utf8')) : undefined;
    if (pointer) return { kind: 'lfs', pointer };
    const mime = imageMimeType(file);
    if (bytes.length > (mime ? 8_000_000 : 1_000_000))
      throw new Error('This file is too large to preview. Open it in your editor.');
    if (mime) return { kind: 'image', dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
    if (bytes.includes(0)) throw new Error('This binary file has no text preview. Open it in your editor.');
    try {
      return { kind: 'text', content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    } catch {
      throw new Error('This file is not UTF-8 text. Open it in your editor.');
    }
  }

  /** A listing this reader made, by its worktree url and revision; undefined once it has left the few kept. */
  const listing = (url: string, baseSha: string, headSha: string): LocalChanges | undefined =>
    snapshots.get(`${url}\u0000${baseSha}\u0000${headSha}`);
  /** The listing a request names and its file, as `file` finds them: only what a read of this worktree listed. */
  function find(request: Pick<PrFileRequest, 'url' | 'path' | 'baseSha' | 'headSha'>) {
    const snapshot = snapshots.get(`${request.url}\u0000${request.baseSha}\u0000${request.headSha}`);
    const entry = snapshot?.files.find((item) => item.path === request.path);
    if (!snapshot || !entry) throw new Error('Refresh these changes before opening the file.');
    return { snapshot, file: entry };
  }

  /**
   * A listed file's bytes on disk, exactly as the listing pinned them: refused when they no longer hash to the blob SHA
   * the caller's listing showed (a later read at the same revision may list other bytes).
   */
  async function afterBytes(request: PrFileRequest, maxBytes = Infinity): Promise<Buffer> {
    const { snapshot, file: entry } = find(request);
    const cwd = snapshot.local.path;
    const target = path.resolve(cwd, entry.path);
    if (target !== cwd && !target.startsWith(cwd + path.sep)) throw new Error('This file is outside the worktree.');
    if (entry.status === 'deleted') throw new Error('This file was deleted.');
    const stat = await fs.lstat(target).catch(() => undefined);
    if (!stat) throw new Error('This file changed on disk. Refresh to see the current changes.');
    // Checked before reading: a large file is never read whole for a caller that would not keep it.
    if (stat.size > maxBytes) throw new Error('This file is too large to keep.');
    // A file the list could not pin is never shown: there is nothing to check its bytes against.
    if (!entry.blobSha)
      throw new Error('Gnosis could not read this file when it listed the changes. Refresh to try again.');
    const bytes = stat.isSymbolicLink() ? await fs.readlink(target, { encoding: 'buffer' }) : await fs.readFile(target);
    const expected = request.expectedBlobSha ?? entry.blobSha;
    if (blobSha(bytes) !== expected) throw new Error('This file changed on disk. Refresh to see the current changes.');
    return bytes;
  }

  async function file(request: PrFileRequest): Promise<PrFileContents> {
    const snapshot = snapshots.get(`${request.url}\u0000${request.baseSha}\u0000${request.headSha}`);
    const entry = snapshot?.files.find((item) => item.path === request.path);
    if (!snapshot || !entry) throw new Error('Refresh these changes before opening the file.');
    const cwd = snapshot.local.path;
    const target = path.resolve(cwd, entry.path);
    if (target !== cwd && !target.startsWith(cwd + path.sep)) throw new Error('This file is outside the worktree.');
    const before = async (): Promise<PrFileSide> => {
      if (entry.status === 'added' || snapshot.local.from === EMPTY_TREE) return { kind: 'absent' };
      const bytes = await limit(() =>
        readBlob(cwd, ['cat-file', 'blob', `${snapshot.local.from}:${entry.previousPath ?? entry.path}`], {
          timeout,
          maxBuffer: 64 * 1024 * 1024,
        })
      );
      return sideFrom(bytes, entry.previousPath ?? entry.path);
    };
    const after = async (): Promise<PrFileSide> => {
      if (entry.status === 'deleted') return { kind: 'absent' };
      return sideFrom(await afterBytes(request), entry.path);
    };
    if (request.afterOnly) return { before: { kind: 'absent' }, after: await after() };
    const [b, a] = await Promise.all([before(), after()]);
    return { before: b, after: a };
  }

  /**
   * What the base menu offers: the default branch, and the nearest other local branch the branch sits on (its tip is
   * in HEAD's history, has commits the default branch lacks, and is not HEAD), plus the branch's recent commits for
   * Compare commits….
   */
  async function bases(worktree: string): Promise<LocalWorkBases> {
    const cwd = path.resolve(worktree);
    const [head, branch] = await Promise.all([headOf(cwd), branchOf(cwd)]);
    const remote = await remoteOf(cwd, branch);
    const defaultBranch = await defaultRef(cwd, remote);
    let parent: { branch: string; ahead: number } | undefined;
    if (head && defaultBranch) {
      const listed = await tryRun(cwd, [
        'for-each-ref',
        '--format=%(refname:short)%00%(objectname)',
        '--merged=HEAD',
        `--no-merged=${defaultBranch}`,
        'refs/heads/',
      ]);
      const candidates = (listed ?? '')
        .split('\n')
        .map((line) => line.split('\0'))
        .filter(([name, sha]) => validRefName(name) && sha && name !== branch && sha !== head)
        .slice(0, 30);
      for (const [name] of candidates) {
        const sides = parseLeftRight(
          (await tryRun(cwd, ['rev-list', '--left-right', '--count', `${name}...HEAD`])) ?? ''
        );
        if (sides && (!parent || sides.ahead < parent.ahead)) parent = { branch: name, ahead: sides.ahead };
      }
    }
    const from = defaultBranch && head ? await mergeBase(cwd, defaultBranch) : undefined;
    const log = head
      ? await tryRun(cwd, [
          'log',
          '--no-show-signature',
          '-n',
          '50',
          '--format=%H%x00%s%x00%cI',
          ...(from ? [`${from}..HEAD`] : ['HEAD']),
        ])
      : undefined;
    const commits = (log ?? '')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha, subject, date] = line.split('\0');
        return { sha, subject, date };
      });
    // The repository the branch pushes to, so a stranger's fork PR with the same branch name is not this branch's.
    const remoteUrl = remote && (await tryRun(cwd, ['remote', 'get-url', remote]))?.trim();
    const upstreamRepo = remoteUrl ? parseGitHubRemote(remoteUrl) : undefined;
    return {
      defaultBranch,
      ...(parent ? { parent } : {}),
      commits,
      ...(from ? { mergeBase: from } : {}),
      ...(upstreamRepo ? { upstreamRepo } : {}),
    };
  }

  return { read, file, bytes: afterBytes, find, listing, fingerprint, bases };
}
export type LocalWorkChanges = ReturnType<typeof createLocalWorkChanges>;
