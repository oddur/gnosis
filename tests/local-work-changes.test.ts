import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalWorkChanges, newFilePatch } from '../src/local-work-changes';
import { runLocalGit, type LocalGitRunner } from '../lib/local-work-git';
import { chooseBase, describeBase, localSubject, openPrForBranch, validBase, validRefName, type LocalChanges } from '../lib/local-work-base';
import { isWorktreeUrl, worktreePath, worktreeUrl } from '../lib/local-url';
import { parseLocalUrl } from '../lib/localGit';
import { EMPTY_TREE } from '../lib/local-clone';
import { fileRevisionKey } from '../lib/pr-changes';
import { commitViewedKey } from '../lib/pr-commits';
import { LOCAL_COMMIT_LIMIT, commitSummaryKey, isCommitSha, localCommitSelection, rangeSelection, selectedLocalCommits, splitMessage } from '../lib/local-commits';
import type { CommitSelection } from '../lib/pr-commits';
import { waitUntil } from './wait-until';

const env: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tmp = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `gnosis-local-changes-${name}-`)));
const write = (dir: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};

/** origin with main and release; a clone; a feature worktree with a commit, edits, an untracked and an ignored file. */
function setup() {
  const origin = tmp('origin');
  git(origin, 'init', '--bare', '-b', 'main');
  const clone = tmp('clone');
  git(clone, 'init', '-b', 'main');
  git(clone, 'remote', 'add', 'origin', origin);
  write(clone, 'a.txt', 'one\ntwo\nthree\n');
  write(clone, 'gone.txt', 'bye\n');
  write(clone, '.gitignore', '*.log\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-m', 'base');
  git(clone, 'branch', 'release');
  git(clone, 'push', '-u', 'origin', 'main', 'release');
  git(clone, 'remote', 'set-head', 'origin', 'main');
  const base = git(clone, 'rev-parse', 'HEAD');
  const feature = path.join(tmp('wt'), 'feature');
  git(clone, 'worktree', 'add', '-b', 'feature', feature);
  write(feature, 'committed.txt', 'in a commit\n');
  git(feature, 'add', '.');
  git(feature, 'commit', '-m', 'feature work');
  write(feature, 'a.txt', 'one\nTWO\nthree\n');
  fs.rmSync(path.join(feature, 'gone.txt'));
  write(feature, 'notes/new.md', 'fresh\nfile');
  write(feature, 'debug.log', 'ignored\n');
  return { origin, clone, feature, base };
}

const byPath = (changes: LocalChanges) => new Map(changes.files.map((file) => [file.path, file]));

void test('worktree urls are local urls that parseLocalUrl refuses', () => {
  const url = worktreeUrl('/Users/dev/src/engine');
  assert.equal(url, 'local:/Users/dev/src/engine#worktree');
  assert.equal(isWorktreeUrl(url), true);
  assert.equal(worktreePath(url), '/Users/dev/src/engine');
  assert.equal(isWorktreeUrl('local:/repo#main..HEAD'), false);
  assert.throws(() => parseLocalUrl(url));
});

void test('newFilePatch writes the patch Git writes for a new file', () => {
  assert.deepEqual(newFilePatch(Buffer.from('a\nb\n')), { patch: '@@ -0,0 +1,2 @@\n+a\n+b', additions: 2 });
  assert.deepEqual(newFilePatch(Buffer.from('only')), { patch: '@@ -0,0 +1 @@\n+only\n\\ No newline at end of file', additions: 1 });
  assert.deepEqual(newFilePatch(Buffer.from([0, 1, 2])), { additions: 0 });
});

void test('base choice: open PR by head branch and repository, else the default branch, an override wins', () => {
  const pr = (over: Record<string, unknown>) => ({
    url: 'https://github.com/o/r/pull/1', number: 1, repo: 'o/r', headRepo: 'o/r', headBranch: 'feature', baseBranch: 'release',
    baseSha: 'b'.repeat(40), state: 'open' as const, merged: false, updatedAt: '2026-11-01T00:00:00Z', ...over,
  });
  const known = [
    pr({ url: 'u/closed', number: 2, state: 'closed' }),
    pr({ url: 'u/other', number: 3, headBranch: 'other' }),
    pr({ url: 'u/fork', number: 4, repo: 'up/r', headRepo: 'me/r', baseBranch: 'main' }),
    pr({ url: 'u/new', number: 5, updatedAt: '2026-11-20T00:00:00Z' }),
    pr({}),
  ];
  assert.equal(openPrForBranch(known, 'O/R', 'feature')?.number, 5, 'newest open PR for this repo and branch');
  assert.equal(openPrForBranch(known, 'me/r', 'feature')?.number, 4, 'a fork clone matches the head repository');
  assert.equal(openPrForBranch(known, 'o/r', undefined), undefined);
  assert.deepEqual(chooseBase(openPrForBranch(known, 'o/r', 'feature')), { kind: 'pr', url: 'u/new', number: 5, branch: 'release', sha: 'b'.repeat(40) });
  assert.deepEqual(chooseBase(undefined), { kind: 'default' });
  assert.deepEqual(chooseBase(known[4], { kind: 'branch', ref: 'feature-1' }), { kind: 'branch', ref: 'feature-1' });
  assert.equal(describeBase({ kind: 'pr', url: '', number: 7, branch: 'main' }), 'main (PR #7)');
  assert.equal(validBase({ kind: 'branch', ref: '--upload-pack=x' }), undefined);
  assert.equal(validBase({ kind: 'branch', ref: 'a..b' }), undefined);
  assert.deepEqual(validBase({ kind: 'commit', sha: 'abc1234' }), { kind: 'commit', sha: 'abc1234' });
});

void test('Branch scope: merge base with origin/main to the working tree, untracked included, ignored left out', async () => {
  const { feature, base } = setup();
  const reader = createLocalWorkChanges();
  const changes = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
  assert.equal(changes.local.from, base);
  assert.equal(changes.local.baseLabel, 'origin/main');
  assert.equal(changes.metadata.baseSha, base);
  assert.equal(changes.metadata.commitCount, 1);
  assert.match(changes.metadata.headSha, /^[a-f\d]{40}$/);
  assert.equal(changes.url, worktreeUrl(feature));
  assert.equal(changes.metadata.title, 'feature');
  const files = byPath(changes);
  assert.deepEqual([...files.keys()], ['a.txt', 'committed.txt', 'gone.txt', 'notes/new.md']);
  assert.equal(files.get('a.txt')?.status, 'modified');
  assert.equal(files.get('a.txt')?.patch, '@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three');
  assert.equal(files.get('gone.txt')?.status, 'deleted');
  assert.equal(files.get('notes/new.md')?.status, 'added');
  assert.equal(files.get('notes/new.md')?.additions, 2);
  // The head side of a working-tree file is its content hash.
  assert.equal(files.get('a.txt')?.blobSha, git(feature, 'hash-object', 'a.txt'));
  assert.equal(files.get('notes/new.md')?.blobSha, git(feature, 'hash-object', 'notes/new.md'));
  // Nothing was written: no objects for the working-tree contents.
  assert.throws(() => git(feature, 'cat-file', '-e', files.get('a.txt')?.blobSha ?? ''));
  const subject = localSubject(changes);
  assert.equal(subject.kind, 'local');
  assert.equal(subject.members[0].url, changes.url);
});

void test('Uncommitted scope: HEAD to the working tree', async () => {
  const { feature } = setup();
  const changes = await createLocalWorkChanges().read({ repo: 'o/r', path: feature, scope: 'uncommitted', base: { kind: 'default' } });
  assert.equal(changes.local.from, git(feature, 'rev-parse', 'HEAD'));
  assert.deepEqual(changes.files.map((file) => file.path), ['a.txt', 'gone.txt', 'notes/new.md']);
});

void test('bases: the PR base, an exact commit, a missing branch falls back with a warning', async () => {
  const { clone, feature, base } = setup();
  // release moves on after the branch started: the PR's merge base stays the fork point.
  write(clone, 'release.txt', 'r\n');
  git(clone, 'checkout', '-q', 'release');
  git(clone, 'add', '.');
  git(clone, 'commit', '-m', 'release only');
  git(clone, 'push', 'origin', 'release');
  git(clone, 'checkout', '-q', 'main');
  const reader = createLocalWorkChanges();
  const pr = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'pr', url: 'u', number: 9, branch: 'release' } });
  assert.equal(pr.local.from, base);
  assert.equal(pr.local.baseLabel, 'release (PR #9)');
  assert.ok(!pr.files.some((file) => file.path === 'release.txt'));
  const head = git(feature, 'rev-parse', 'HEAD');
  const exact = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'commit', sha: head } });
  assert.equal(exact.local.from, head);
  assert.ok(!exact.files.some((file) => file.path === 'committed.txt'));
  const missing = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'branch', ref: 'nope' } });
  assert.equal(missing.local.from, base);
  assert.match(missing.local.warnings[0], /nope is not in this clone/);
});

void test('Viewed keys follow content: reopen when edited, stay when committed unchanged', async () => {
  const { feature } = setup();
  const reader = createLocalWorkChanges();
  const read = () => reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
  const first = byPath(await read());
  write(feature, 'notes/new.md', 'fresh\nfile\nmore');
  const edited = byPath(await read());
  assert.notEqual(edited.get('notes/new.md')?.changeId, first.get('notes/new.md')?.changeId, 'an edit opens the file again');
  assert.equal(edited.get('a.txt')?.changeId, first.get('a.txt')?.changeId, 'other files keep their mark');
  git(feature, 'add', '-A');
  git(feature, 'commit', '-m', 'commit the work');
  const committed = await read();
  const after = byPath(committed);
  assert.equal(after.get('a.txt')?.changeId, first.get('a.txt')?.changeId, 'committing unchanged keeps Viewed');
  assert.equal(after.get('notes/new.md')?.changeId, edited.get('notes/new.md')?.changeId);
  assert.equal(after.get('gone.txt')?.changeId, first.get('gone.txt')?.changeId);
});

void test('the revision is stable across edits, so a refresh re-aliases only the files that changed', async () => {
  const { feature } = setup();
  const reader = createLocalWorkChanges();
  const read = () => reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
  const one = await read();
  write(feature, 'a.txt', 'edited\n');
  const two = await read();
  assert.equal(two.metadata.headSha, one.metadata.headSha);
  const key = (changes: LocalChanges, file: string) => fileRevisionKey(changes.url, file, changes.metadata.baseSha, changes.metadata.headSha);
  assert.equal(key(two, 'gone.txt'), key(one, 'gone.txt'));
  assert.notEqual(byPath(two).get('a.txt')?.changeId, byPath(one).get('a.txt')?.changeId);
  assert.equal(byPath(two).get('gone.txt')?.changeId, byPath(one).get('gone.txt')?.changeId);
  // The newest list answers file reads at that revision.
  assert.deepEqual((await reader.file({ url: two.url, baseSha: two.metadata.baseSha, headSha: two.metadata.headSha, path: 'a.txt' })).after, { kind: 'text', content: 'edited\n' });
});

void test('symlinks, dangling links, vanished files and nested repositories', async () => {
  const { feature } = setup();
  fs.symlinkSync('a.txt', path.join(feature, 'link'));
  fs.symlinkSync('missing-target', path.join(feature, 'dangling'));
  const nested = path.join(feature, 'nested');
  fs.mkdirSync(nested);
  git(nested, 'init', '-b', 'main');
  write(nested, 'inner.txt', 'x\n');
  const reader = createLocalWorkChanges();
  const changes = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
  const files = byPath(changes);
  assert.ok(!files.has('nested/') && !files.has('nested'), 'a nested repository is not a file');
  // A link's head side is its target, as Git stores it, and the link opens.
  assert.equal(files.get('link')?.blobSha, execFileSync('git', ['hash-object', '--stdin'], { input: 'a.txt' }).toString().trim());
  assert.ok(files.get('dangling')?.blobSha);
  const request = (file: string) => ({ url: changes.url, baseSha: changes.metadata.baseSha, headSha: changes.metadata.headSha, path: file });
  assert.deepEqual((await reader.file(request('link'))).after, { kind: 'text', content: 'a.txt' });
  assert.deepEqual((await reader.file(request('dangling'))).after, { kind: 'text', content: 'missing-target' });
  // Every other file still has its hash; one that vanishes after listing never opens.
  assert.ok(files.get('a.txt')?.blobSha && files.get('notes/new.md')?.blobSha);
  fs.rmSync(path.join(feature, 'notes/new.md'));
  await assert.rejects(reader.file(request('notes/new.md')), /changed on disk/);
});

void test('a stranger’s fork PR with the same branch name is not this branch’s', () => {
  const pr = { url: 'https://github.com/up/r/pull/8', number: 8, repo: 'up/r', headRepo: 'stranger/r', headBranch: 'patch-1', baseBranch: 'main', baseSha: 'c'.repeat(40), state: 'open' as const, merged: false, updatedAt: '2026-11-01T00:00:00Z' };
  assert.equal(openPrForBranch([pr], 'up/r', 'patch-1'), undefined);
  assert.equal(openPrForBranch([pr], 'up/r', 'patch-1', 'up/r'), undefined);
  assert.equal(openPrForBranch([pr], 'up/r', 'patch-1', 'Stranger/R')?.number, 8, 'the branch pushes to that fork');
  assert.equal(openPrForBranch([pr], 'stranger/r', 'patch-1')?.number, 8, 'the clone is the head repository');
  assert.equal(openPrForBranch([{ ...pr, headRepo: undefined } as unknown as typeof pr], 'up/r', 'patch-1')?.number, 8);
});

void test('branch names follow Git’s ref rules', () => {
  for (const ok of ['feature/x', 'fix+1', 'issue#12', 'me@work', 'a,b', 'ünïcode', 'origin/release-1.2'])
    assert.ok(validRefName(ok), ok);
  for (const bad of ['-x', 'a..b', 'a@{1}', '@', 'a b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[', 'a\\b', 'a/', '/a', 'a//b', '.a', 'a/.b', 'a.lock', 'a.', 'tab\tx', ''])
    assert.ok(!validRefName(bad), JSON.stringify(bad));
  assert.deepEqual(validBase({ kind: 'branch', ref: 'fix+1' }), { kind: 'branch', ref: 'fix+1' });
});

void test('a PR base in a fork clone uses the base repository’s remote, not the fork’s stale origin', async () => {
  const { origin, clone, base } = setup();
  // An upstream remote whose main moved on; the clone's own origin/main stays behind.
  const upstream = tmp('upstream');
  git(upstream, 'clone', '--bare', '-q', origin, '.');
  const work = tmp('upwork');
  git(work, 'clone', '-q', upstream, '.');
  write(work, 'upstream.txt', 'u\n');
  git(work, 'add', '.');
  git(work, 'commit', '-m', 'upstream moves');
  git(work, 'push', '-q', 'origin', 'main');
  const moved = git(work, 'rev-parse', 'HEAD');
  // GitHub-shaped remote urls, rewritten to the local folders.
  git(clone, 'config', `url.${upstream}.insteadOf`, 'https://github.com/up/r');
  git(clone, 'remote', 'add', 'upstream', 'https://github.com/up/r');
  git(clone, 'fetch', '-q', 'upstream');
  const feature = path.join(tmp('wt'), 'fork-feature');
  git(clone, 'worktree', 'add', '-b', 'fork-feature', feature, 'upstream/main');
  write(feature, 'mine.txt', 'm\n');
  git(feature, 'add', '.');
  git(feature, 'commit', '-m', 'mine');
  const changes = await createLocalWorkChanges().read({ repo: 'me/r', path: feature, scope: 'branch', base: { kind: 'pr', url: 'https://github.com/up/r/pull/3', number: 3, branch: 'main' } });
  assert.equal(changes.local.from, moved, 'merge base with upstream/main');
  assert.notEqual(changes.local.from, base);
  assert.deepEqual(changes.files.map((file) => file.path), ['mine.txt']);
});

void test('file reads: both sides, and fail closed when the file changed on disk', async () => {
  const { feature } = setup();
  const reader = createLocalWorkChanges();
  const changes = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
  const request = (file: string) => ({ url: changes.url, baseSha: changes.metadata.baseSha, headSha: changes.metadata.headSha, path: file });
  assert.deepEqual(await reader.file(request('a.txt')), {
    before: { kind: 'text', content: 'one\ntwo\nthree\n' },
    after: { kind: 'text', content: 'one\nTWO\nthree\n' },
  });
  assert.deepEqual(await reader.file(request('gone.txt')), { before: { kind: 'text', content: 'bye\n' }, after: { kind: 'absent' } });
  assert.deepEqual((await reader.file(request('notes/new.md'))).before, { kind: 'absent' });
  write(feature, 'a.txt', 'edited again\n');
  await assert.rejects(reader.file(request('a.txt')), /changed on disk/);
  await assert.rejects(reader.file({ ...request('a.txt'), headSha: 'f'.repeat(40) }), /Refresh these changes/);
  await assert.rejects(reader.file(request('../outside')), /Refresh these changes/);
});

void test('the fingerprint moves when an already-modified file is edited again, and not on a plain re-read', async () => {
  const { feature } = setup();
  const reader = createLocalWorkChanges();
  const one = await reader.fingerprint(feature);
  assert.equal((await reader.fingerprint(feature)).state, one.state);
  // The edit changes the file's size, so the fingerprint moves however coarse the file system's modification times are.
  write(feature, 'a.txt', 'one\nTWO\nthree\nfour\n');
  assert.notEqual((await reader.fingerprint(feature)).state, one.state);
});

void test('the file limit cuts the list and says how many files changed', async () => {
  const { feature } = setup();
  for (let i = 0; i < 6; i++) write(feature, `bulk/${i}.txt`, `${i}\n`);
  const changes = await createLocalWorkChanges({ fileLimit: 5 }).read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
  assert.equal(changes.files.length, 5);
  assert.equal(changes.filesTruncated, true);
  assert.equal(changes.metadata.changedFileCount, 10);
  assert.equal(changes.local.totalFiles, 10);
});

void test('an unborn branch compares against the empty tree', async () => {
  const repo = tmp('unborn');
  git(repo, 'init', '-b', 'main');
  write(repo, 'first.txt', 'hello\n');
  const changes = await createLocalWorkChanges().read({ repo: 'o/r', path: repo, scope: 'uncommitted', base: { kind: 'default' } });
  assert.equal(changes.local.from, EMPTY_TREE);
  assert.deepEqual(changes.files.map((file) => [file.path, file.status]), [['first.txt', 'added']]);
});

void test('the base menu suggests the local branch the branch sits on, and lists its commits', async () => {
  const { clone, feature } = setup();
  const second = path.join(tmp('wt'), 'feature-2');
  git(feature, 'branch', 'feature-1-mid');
  git(clone, 'worktree', 'add', '-b', 'feature-2', second, 'feature');
  write(second, 'second.txt', 'two\n');
  git(second, 'add', '.');
  git(second, 'commit', '-m', 'second feature');
  const bases = await createLocalWorkChanges().bases(second);
  assert.equal(bases.defaultBranch, 'origin/main');
  // feature and feature-1-mid point at the same commit, one ahead of the base: the nearest one wins, by name order.
  assert.ok(bases.parent && ['feature', 'feature-1-mid'].includes(bases.parent.branch));
  assert.equal(bases.parent.ahead, 1);
  assert.deepEqual(bases.commits.map((commit) => commit.subject), ['second feature', 'feature work']);
});

void test('hashing never runs .gitattributes filters, and filtered files still open', async () => {
  const { clone, feature } = setup();
  const marker = path.join(tmp('marker'), 'ran');
  // A clean filter that leaves a trace if anything runs it (Git LFS's would copy files into .git/lfs).
  git(clone, 'config', 'filter.mark.clean', `sh -c 'touch ${marker}; cat'`);
  git(clone, 'config', 'filter.mark.smudge', 'cat');
  write(feature, '.gitattributes', '*.dat filter=mark\n');
  write(feature, 'blob.dat', 'raw bytes\n');
  fs.rmSync(marker, { force: true });
  const reader = createLocalWorkChanges();
  const changes = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
  const file = byPath(changes).get('blob.dat');
  assert.equal(file?.blobSha, execFileSync('git', ['hash-object', '--no-filters', '--stdin'], { input: 'raw bytes\n' }).toString().trim());
  const contents = await reader.file({ url: changes.url, baseSha: changes.metadata.baseSha, headSha: changes.metadata.headSha, path: 'blob.dat' });
  assert.deepEqual(contents.after, { kind: 'text', content: 'raw bytes\n' });
  assert.equal(fs.existsSync(marker), false, 'no clean filter ran');
});

void test('a slower read that started first never replaces the newer list', async () => {
  const { feature } = setup();
  let hold: Promise<void> | undefined;
  const state = { parked: false };
  let release!: () => void;
  const slow: LocalGitRunner = async (cwd, args, options) => {
    // The first read waits at its last Git call, after it hashed the working tree.
    if (hold && args[0] === 'rev-list' && args[1] === '--count') {
      const wait = hold;
      hold = undefined;
      state.parked = true;
      await wait;
    }
    return runLocalGit(cwd, args, options);
  };
  hold = new Promise<void>((resolve) => (release = resolve));
  const reader = createLocalWorkChanges({ git: slow });
  const request = { repo: 'o/r', path: feature, scope: 'branch' as const, base: { kind: 'default' as const } };
  const first = reader.read(request);
  // Wait until the first read is parked at its count.
  await waitUntil(() => state.parked, 'the first read to park at its count');
  write(feature, 'a.txt', 'newer\n');
  const second = await reader.read(request);
  release();
  const older = await first;
  assert.equal(older.metadata.headSha, second.metadata.headSha, 'one revision key for both');
  const contents = await reader.file({ url: second.url, baseSha: second.metadata.baseSha, headSha: second.metadata.headSha, path: 'a.txt' });
  assert.deepEqual(contents.after, { kind: 'text', content: 'newer\n' });
});

void test('an untracked file that cannot be read lists unpinned and refuses to open', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const { feature } = setup();
  write(feature, 'locked.txt', 'secret\n');
  fs.chmodSync(path.join(feature, 'locked.txt'), 0o000);
  try {
    const reader = createLocalWorkChanges();
    const changes = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
    const file = byPath(changes).get('locked.txt');
    assert.ok(file);
    assert.equal(file.blobSha, undefined);
    assert.equal(file.patch, undefined);
    await assert.rejects(
      reader.file({ url: changes.url, baseSha: changes.metadata.baseSha, headSha: changes.metadata.headSha, path: 'locked.txt' }),
      /could not read this file/
    );
    const again = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
    assert.notEqual(byPath(again).get('locked.txt')?.changeId, file.changeId, 'no Viewed mark sticks to unchecked content');
  } finally {
    fs.chmodSync(path.join(feature, 'locked.txt'), 0o644);
  }
});

void test('viewed-version bytes: exactly the listed bytes, a BOM kept, and a file over the limit never read whole', async () => {
  const { feature } = setup();
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('with bom\n')]);
  fs.writeFileSync(path.join(feature, 'bom.txt'), bom);
  write(feature, 'big.txt', 'x'.repeat(2_000));
  const reader = createLocalWorkChanges();
  const changes = await reader.read({ repo: 'o/r', path: feature, scope: 'branch', base: { kind: 'default' } });
  const at = (file: string) => ({ url: changes.url, baseSha: changes.metadata.baseSha, headSha: changes.metadata.headSha, path: file });
  assert.deepEqual(await reader.bytes(at('bom.txt')), bom);
  await assert.rejects(reader.bytes(at('big.txt'), 1_000), /too large/);
  assert.equal((await reader.bytes(at('big.txt'), 5_000)).length, 2_000);
  // Edited since the listing: refused, as Changes refuses it.
  write(feature, 'bom.txt', 'edited\n');
  await assert.rejects(reader.bytes(at('bom.txt')), /changed on disk/);
});

// The Commits tab (docs/local-work.md, iteration 3).
void test('commits: the branch since its base, oldest first, with multi-line and unicode messages', async () => {
  const { feature, base } = setup();
  write(feature, 'second.txt', 'two\n');
  git(feature, 'add', 'second.txt');
  git(feature, 'commit', '-m', 'Grüße: handle naïve café ☕\n\nBody line one.\n\n<b>Not markup</b> & more.');
  const reader = createLocalWorkChanges();
  const list = await reader.commits({ repo: 'o/r', path: feature, base: { kind: 'default' } });
  assert.equal(list.url, worktreeUrl(feature));
  assert.equal(list.branch, 'feature');
  assert.equal(list.from, base);
  assert.equal(list.baseLabel, 'origin/main');
  assert.equal(list.head, git(feature, 'rev-parse', 'HEAD'));
  assert.equal(list.total, 2);
  assert.deepEqual(list.commits.map((c) => splitMessage(c.message).title), ['feature work', 'Grüße: handle naïve café ☕']);
  const newest = list.commits[1];
  assert.equal(newest.message, 'Grüße: handle naïve café ☕\n\nBody line one.\n\n<b>Not markup</b> & more.');
  assert.deepEqual(splitMessage(newest.message), { title: 'Grüße: handle naïve café ☕', body: 'Body line one.\n\n<b>Not markup</b> & more.' });
  assert.equal(newest.author.name, 'Dev');
  assert.equal(newest.url, '', 'a local commit has no GitHub url');
  assert.deepEqual(newest.parents, [list.commits[0].sha]);
  // setup() leaves a.txt edited, gone.txt deleted and notes/new.md untracked (the ignored log does not count).
  assert.equal(list.uncommitted, 3);
  assert.equal(list.state, (await reader.fingerprint(feature)).state);
});

void test('commits: a base override, a branch at its base, a detached HEAD and an unborn branch', async () => {
  const { clone, feature, base } = setup();
  const first = git(feature, 'rev-parse', 'HEAD');
  write(feature, 'later.txt', 'later\n');
  git(feature, 'add', 'later.txt');
  git(feature, 'commit', '-m', 'later');
  const reader = createLocalWorkChanges();
  // Compare commits…: only the commits after the chosen one.
  const after = await reader.commits({ repo: 'o/r', path: feature, base: { kind: 'commit', sha: first } });
  assert.deepEqual(after.commits.map((c) => c.message), ['later']);
  assert.equal(after.from, first);
  // The clone's main sits at its base: no commits, a clean tree.
  const main = await reader.commits({ repo: 'o/r', path: clone, base: { kind: 'default' } });
  assert.equal(main.from, base);
  assert.deepEqual([main.commits.length, main.total, main.uncommitted], [0, 0, 0]);
  // Detached: no branch, the commits since the default branch still list.
  const detached = path.join(tmp('wt'), 'detached');
  git(clone, 'worktree', 'add', '--detach', detached, first);
  const loose = await reader.commits({ repo: 'o/r', path: detached, base: { kind: 'default' } });
  assert.equal(loose.branch, undefined);
  assert.equal(loose.head, first);
  assert.deepEqual(loose.commits.map((c) => c.message), ['feature work']);
  // Unborn: nothing to list, nothing to compare.
  const empty = tmp('unborn');
  git(empty, 'init', '-b', 'main');
  write(empty, 'draft.txt', 'draft\n');
  const unborn = await reader.commits({ repo: 'o/r', path: empty, base: { kind: 'default' } });
  assert.deepEqual([unborn.head, unborn.from, unborn.commits.length, unborn.uncommitted], [undefined, undefined, 0, 1]);
});

void test('commits: only the newest list (250 in the app), the rest are counted', async () => {
  assert.equal(LOCAL_COMMIT_LIMIT, 250);
  const { feature } = setup();
  // Six more commits, made with plumbing so the test stays fast; a limit of 4 stands in for 250.
  let parent = git(feature, 'rev-parse', 'HEAD');
  const tree = git(feature, 'rev-parse', 'HEAD^{tree}');
  for (let i = 0; i < 6; i++) parent = git(feature, 'commit-tree', tree, '-p', parent, '-m', `step ${i}`);
  git(feature, 'update-ref', 'refs/heads/feature', parent);
  const list = await createLocalWorkChanges({ commitLimit: 4 }).commits({ repo: 'o/r', path: feature, base: { kind: 'default' } });
  assert.equal(list.total, 7);
  assert.deepEqual(list.commits.map((c) => c.message), ['step 2', 'step 3', 'step 4', 'step 5']);
});

void test('commit comparisons: one commit or a range, both sides from Git objects, refused when invalid', async () => {
  const { feature, base } = setup();
  const first = git(feature, 'rev-parse', 'HEAD');
  // Leave setup()'s uncommitted edits out of the commit.
  git(feature, 'checkout', '--', '.');
  fs.rmSync(path.join(feature, 'notes'), { recursive: true });
  write(feature, 'committed.txt', 'in a commit\nand more\n');
  git(feature, 'mv', 'a.txt', 'b.txt');
  git(feature, 'commit', '-am', 'second');
  const second = git(feature, 'rev-parse', 'HEAD');
  const reader = createLocalWorkChanges();
  const list = await reader.commits({ repo: 'o/r', path: feature, base: { kind: 'default' } });
  const one = await reader.commit({ repo: 'o/r', path: feature, selection: localCommitSelection(list, second) });
  assert.equal(one.url, worktreeUrl(feature));
  assert.equal(one.metadata.baseSha, first);
  assert.equal(one.metadata.headSha, second);
  assert.equal(one.comparison?.lastSha, second);
  const files = new Map(one.files.map((file) => [file.path, file]));
  assert.deepEqual([...files.keys()], ['b.txt', 'committed.txt']);
  assert.equal(files.get('b.txt')?.status, 'renamed');
  assert.equal(files.get('b.txt')?.previousPath, 'a.txt');
  assert.equal(files.get('committed.txt')?.additions, 1);
  assert.match(files.get('committed.txt')?.patch ?? '', /\+and more/);
  // An edit on disk since: the file still reads the committed blobs.
  write(feature, 'committed.txt', 'edited on disk\n');
  const request = { url: one.url, baseSha: first, headSha: second, comparison: one.comparison, path: 'committed.txt', expectedBlobSha: files.get('committed.txt')?.blobSha };
  assert.deepEqual(await reader.file(request), {
    before: { kind: 'text', content: 'in a commit\n' },
    after: { kind: 'text', content: 'in a commit\nand more\n' },
  });
  await assert.rejects(reader.file({ ...request, expectedBlobSha: 'f'.repeat(40) }), /Refresh/);
  // Without the comparison, the commit's revision is never read as a working-tree listing.
  await assert.rejects(reader.file({ ...request, comparison: undefined }), /Refresh/);
  // A range: the first commit's parent to the last.
  const range = await reader.commit({ repo: 'o/r', path: feature, selection: localCommitSelection(list, first, second) });
  assert.equal(range.metadata.baseSha, base);
  assert.deepEqual(range.files.map((file) => file.path), ['b.txt', 'committed.txt']);
  assert.equal(range.files.find((file) => file.path === 'committed.txt')?.status, 'added');
  // Refused: a reversed range, a short SHA, another worktree's url, a parent that is not one, a commit not in the clone.
  const at = (selection: Partial<CommitSelection>) =>
    reader.commit({ repo: 'o/r', path: feature, selection: { ...localCommitSelection(list, second), ...selection } });
  await assert.rejects(at({ firstSha: second, lastSha: first }), /consecutive/);
  await assert.rejects(at({ lastSha: second.slice(0, 7) }), /Invalid/);
  await assert.rejects(at({ url: worktreeUrl('/elsewhere') }), /Invalid/);
  await assert.rejects(at({ parentSha: base }), /parent/);
  await assert.rejects(at({ firstSha: '0'.repeat(40), lastSha: '0'.repeat(40) }), /not in this clone/);
});

void test('commit file reads rebuild a comparison main no longer holds, only for a worktree the Commits tab read', async () => {
  const { feature } = setup();
  const first = git(feature, 'rev-parse', 'HEAD');
  const parent = git(feature, 'rev-parse', 'HEAD^');
  // Count the rebuilds: each runs `rev-list --parents` once.
  let rebuilds = 0;
  const counting: LocalGitRunner = (cwd, args, options) => {
    if (args[0] === 'rev-list' && args[1] === '--parents') rebuilds++;
    return runLocalGit(cwd, args, options);
  };
  let listed = true;
  const lister = createLocalWorkChanges({ git: counting, listed: (repo, folder) => listed && repo === 'o/r' && folder === feature });
  const list = await lister.commits({ repo: 'o/r', path: feature, base: { kind: 'default' } });
  const comparison = localCommitSelection(list, first);
  const request = { url: list.url, baseSha: parent, headSha: first, comparison, path: 'committed.txt' };
  // A reader that read this worktree's commits but not this comparison (as after eviction): it reads it again, once
  // for reads that arrive together.
  const reads = await Promise.all([lister.file(request), lister.file(request), lister.file({ ...request, afterOnly: true })]);
  assert.deepEqual(reads[0], { before: { kind: 'absent' }, after: { kind: 'text', content: 'in a commit\n' } });
  assert.deepEqual(reads[1], reads[0]);
  assert.equal(rebuilds, 1, 'one rebuild for concurrent reads');
  // A revision the selection does not produce is refused, not read.
  await assert.rejects(lister.file({ ...request, baseSha: first }), /Refresh/);
  // A reader that never read this worktree's commits rebuilds nothing.
  await assert.rejects(createLocalWorkChanges({ listed: () => true }).file(request), /Refresh/);
  // A worktree Local work no longer lists is never read again, even after its commits were read.
  listed = false;
  const dropped = createLocalWorkChanges({ listed: () => listed });
  await dropped.commits({ repo: 'o/r', path: feature, base: { kind: 'default' } });
  await assert.rejects(dropped.file(request), /Refresh/);
  // Without the check at all: fail closed.
  const unchecked = createLocalWorkChanges();
  await unchecked.commits({ repo: 'o/r', path: feature, base: { kind: 'default' } });
  await assert.rejects(unchecked.file(request), /Refresh/);
});

void test('a root commit compares with the repository’s own empty tree, SHA-256 too', async (t) => {
  const emptyTrees: Record<string, string> = {
    sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
  };
  for (const [format, emptyTree] of Object.entries(emptyTrees)) {
    const repo = tmp(`root-${format}`);
    try {
      git(repo, 'init', '-b', 'main', `--object-format=${format}`);
    } catch {
      t.diagnostic(`git cannot make a ${format} repository here; skipped`);
      continue;
    }
    write(repo, 'first.txt', 'first\n');
    git(repo, 'add', 'first.txt');
    git(repo, 'commit', '-m', 'root');
    const root = git(repo, 'rev-parse', 'HEAD');
    const reader = createLocalWorkChanges();
    const list = await reader.commits({ repo: 'o/r', path: repo, base: { kind: 'commit', sha: root } });
    const changes = await reader.commit({ repo: 'o/r', path: repo, selection: localCommitSelection(list, root) });
    assert.equal(changes.metadata.baseSha, emptyTree);
    assert.equal(changes.metadata.baseBranch, 'the empty tree');
    assert.deepEqual(changes.files.map((file) => [file.path, file.status]), [['first.txt', 'added']]);
    const read = await reader.file({ url: changes.url, baseSha: changes.metadata.baseSha, headSha: root, comparison: changes.comparison, path: 'first.txt' });
    assert.deepEqual(read.after, { kind: 'text', content: 'first\n' });
  }
});

void test('commits: a submodule pointer shows as Git shows it, never read as a blob; nested repositories are not counted', async () => {
  const { feature } = setup();
  const pointer = 'a'.repeat(40);
  git(feature, 'update-index', '--add', '--cacheinfo', `160000,${pointer},vendor/lib`);
  git(feature, 'commit', '-m', 'add submodule pointer');
  const sha = git(feature, 'rev-parse', 'HEAD');
  const reader = createLocalWorkChanges();
  const list = await reader.commits({ repo: 'o/r', path: feature, base: { kind: 'default' } });
  const changes = await reader.commit({ repo: 'o/r', path: feature, selection: localCommitSelection(list, sha) });
  const sub = changes.files.find((file) => file.path === 'vendor/lib');
  assert.ok(sub);
  assert.equal(sub.status, 'added');
  assert.equal(sub.blobSha, undefined, 'a gitlink names a commit, not a blob');
  const read = await reader.file({ url: changes.url, baseSha: changes.metadata.baseSha, headSha: sha, comparison: changes.comparison, path: 'vendor/lib' });
  assert.deepEqual(read, { before: { kind: 'absent' }, after: { kind: 'text', content: `Subproject commit ${pointer}\n` } });
  // An untracked nested repository lists as `nested/`: Changes leaves it out, and so does the uncommitted count.
  const before = list.uncommitted;
  const nested = path.join(feature, 'nested');
  fs.mkdirSync(nested);
  git(nested, 'init', '-b', 'main');
  write(nested, 'inner.txt', 'inner\n');
  assert.equal((await reader.commits({ repo: 'o/r', path: feature, base: { kind: 'default' } })).uncommitted, before);
});

void test('a commit’s Viewed mark: the row and the comparison use one key, a root commit’s parent is empty', () => {
  const url = worktreeUrl('/w');
  const root = { sha: 'a'.repeat(40), parents: [] as string[], message: 'root', url: '', verified: false, author: { name: 'Dev' }, committer: 'Dev', authoredAt: '', committedAt: '' };
  const child = { ...root, sha: 'b'.repeat(40), parents: ['a'.repeat(40), 'c'.repeat(40)] };
  const list = { url, repo: 'o/r', path: '/w', base: { kind: 'default' as const }, baseLabel: 'origin/main', from: 'f'.repeat(40), head: child.sha, commits: [root, child], total: 2, uncommitted: 0, state: 's', warnings: [] };
  assert.equal(commitSummaryKey(url, localCommitSelection(list, root.sha), root), commitViewedKey(url, root.sha, ''));
  assert.equal(commitSummaryKey(url, localCommitSelection(list, child.sha), child), commitViewedKey(url, child.sha, 'a'.repeat(40)));
  assert.equal(commitSummaryKey(url, { ...localCommitSelection(list, child.sha), parentSha: 'c'.repeat(40) }, child), commitViewedKey(url, child.sha, 'c'.repeat(40)));
});

void test('commit selections: consecutive ranges of the reading they came from', async () => {
  const { feature } = setup();
  write(feature, 'two.txt', '2\n');
  git(feature, 'add', 'two.txt');
  git(feature, 'commit', '-m', 'two');
  const list = await createLocalWorkChanges().commits({ repo: 'o/r', path: feature, base: { kind: 'default' } });
  const [a, b] = list.commits.map((c) => c.sha);
  assert.deepEqual(rangeSelection(list, a, b), localCommitSelection(list, a, b));
  assert.deepEqual(rangeSelection(list, b, a), localCommitSelection(list, a, b));
  assert.deepEqual(rangeSelection(list, b), localCommitSelection(list, b));
  assert.equal(rangeSelection(list, 'missing'), undefined);
  assert.deepEqual(selectedLocalCommits(list, localCommitSelection(list, a, b)).map((c) => c.sha), [a, b]);
  assert.throws(() => selectedLocalCommits(list, { ...localCommitSelection(list, b), prHeadSha: a }), /Refresh/);
  assert.throws(() => selectedLocalCommits(list, localCommitSelection(list, b, a)), /consecutive/);
  assert.equal(isCommitSha(a), true);
  assert.equal(isCommitSha(a.slice(0, 7)), false);
  assert.equal(isCommitSha(`-${a.slice(1)}`), false);
  assert.deepEqual(splitMessage(''), { title: '', body: '' });
});
