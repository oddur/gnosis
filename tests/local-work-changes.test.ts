import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalWorkChanges, newFilePatch } from '../src/local-work-changes';
import { chooseBase, describeBase, localSubject, openPrForBranch, validBase, type LocalChanges } from '../lib/local-work-base';
import { isWorktreeUrl, worktreePath, worktreeUrl } from '../lib/local-url';
import { parseLocalUrl } from '../lib/localGit';
import { EMPTY_TREE } from '../lib/local-clone';
import { fileRevisionKey } from '../lib/pr-changes';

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
  // The per-revision key changes with the head, so Viewed rides on the content alias (registerChangeProgress).
  assert.notEqual(
    fileRevisionKey(committed.url, 'a.txt', committed.metadata.baseSha, committed.metadata.headSha),
    fileRevisionKey(committed.url, 'a.txt', committed.metadata.baseSha, 'x')
  );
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
  await new Promise((resolve) => setTimeout(resolve, 20));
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
