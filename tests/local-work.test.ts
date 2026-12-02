import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  lastActivity,
  listWorktrees,
  statusPaths,
  worktreeFolderLabel,
  isActiveWorktree,
  parseLeftRight,
  parseStatus,
  parseWorktreeList,
  reposWithoutClone,
  unpushedCount,
  worktreeKey,
  worktreeLabel,
  worktreeSummary,
  type LocalWorktree,
} from '../lib/local-work';
import { canonicalPath, createLocalWorkService } from '../src/local-work-service';
import { loadShowIgnored, setShowIgnored } from '../lib/use-local-work';
import { batchSshAllowed, createLimiter, localGitEnvironment, type LocalGitRunner } from '../lib/local-work-git';

const env: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
// The native realpath spells the folder as Git does (long names on Windows, /private/tmp on macOS).
const tmp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `gnosis-local-work-${name}-`)));

void test('parses git worktree list --porcelain, with and without -z', () => {
  const text = [
    'worktree /repo',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    '',
    'worktree /repo-wt/feature',
    'HEAD 2222222222222222222222222222222222222222',
    'branch refs/heads/feature/one',
    'locked',
    '',
    'worktree /tmp/agent',
    'HEAD 3333333333333333333333333333333333333333',
    'detached',
    'prunable gitdir file points to non-existent location',
    '',
    'worktree /bare.git',
    'bare',
    '',
  ].join('\n');
  const expected = [
    { path: '/repo', head: '1'.repeat(40), branch: 'main', bare: false, detached: false },
    { path: '/repo-wt/feature', head: '2'.repeat(40), branch: 'feature/one', bare: false, detached: false, locked: '' },
    { path: '/tmp/agent', head: '3'.repeat(40), bare: false, detached: true, prunable: 'gitdir file points to non-existent location' },
    { path: '/bare.git', bare: true, detached: false },
  ];
  assert.deepEqual(parseWorktreeList(text), expected);
  assert.deepEqual(parseWorktreeList(text.replaceAll('\n', '\0')), expected);
});

void test('parses git status --porcelain=v2 --branch -z', () => {
  const output = [
    '# branch.oid 4444444444444444444444444444444444444444',
    '# branch.head feature',
    '# branch.upstream origin/feature',
    '# branch.ab +3 -1',
    '1 .M N... 100644 100644 100644 aaaaaaa aaaaaaa src/a.ts',
    '2 R. N... 100644 100644 100644 bbbbbbb bbbbbbb R100 src/new name.ts',
    'src/old name.ts',
    'u UU N... 100644 100644 100644 100644 c c c src/conflict.ts',
    '? notes.md',
    '? scratch/',
    '! ignored.log',
    '',
  ].join('\0');
  assert.deepEqual(parseStatus(output), {
    oid: '4'.repeat(40),
    branch: 'feature',
    upstream: 'origin/feature',
    ahead: 3,
    behind: 1,
    changed: 3,
    untracked: 2,
    conflicted: 1,
  });
  assert.deepEqual(parseStatus('# branch.oid (initial)\0# branch.head (detached)\0'), { changed: 0, untracked: 0, conflicted: 0 });
  assert.deepEqual(parseLeftRight('2\t5\n'), { behind: 2, ahead: 5 });
  assert.equal(parseLeftRight(''), undefined);
});

const worktree = (value: Partial<LocalWorktree> & { path: string }): LocalWorktree => ({ main: false, detached: false, ...value });
const clean = { changed: 0, untracked: 0, conflicted: 0 };

void test('unpushed counts against the upstream, or the base for a branch never pushed', () => {
  const pushed = worktree({ path: '/a', status: { ...clean, upstream: 'origin/a', ahead: 2, behind: 0 }, base: { ref: 'origin/main', ahead: 9, behind: 0 } });
  const local = worktree({ path: '/b', status: clean, base: { ref: 'origin/main', ahead: 4, behind: 1 } });
  assert.equal(unpushedCount(pushed), 2);
  assert.equal(unpushedCount(local), 4);
  assert.equal(unpushedCount(worktree({ path: '/c', status: clean })), undefined);
  assert.equal(worktreeSummary(worktree({ path: '/d', status: { changed: 1, untracked: 1, conflicted: 0 }, base: { ref: 'o/m', ahead: 3, behind: 0 } })), '3 unpushed · 2 uncommitted');
  assert.equal(worktreeSummary(worktree({ path: '/e', status: { ...clean, upstream: 'o/e', ahead: 0, behind: 2 } })), '');
  assert.equal(isActiveWorktree(worktree({ path: '/f', error: 'Git took too long to answer.' })), true);
  assert.equal(worktreeLabel(worktree({ path: '/x/agent-7', detached: true, head: 'abcdef0123' })), 'agent-7');
  assert.equal(worktreeLabel(worktree({ path: '/x/feature', branch: 'feature/x' })), 'feature/x');
});

void test('lists worktrees by recent activity, five at a time, detached folded, hidden and ignored left out', () => {
  const at = (minutes: number) => Date.UTC(2026, 10, 30, 12, minutes);
  const list = [
    worktree({ path: '/src/r', branch: 'main', main: true, status: clean, activity: at(1) }),
    worktree({ path: '/src/r-wt/zeta', branch: 'zeta', status: { ...clean, changed: 1 }, activity: at(9) }),
    worktree({ path: '/src/r-wt/alpha', branch: 'alpha', status: clean, base: { ref: 'o/m', ahead: 2, behind: 0 }, activity: at(5) }),
    worktree({ path: '/src/r-wt/old', branch: 'old', status: clean }),
    worktree({ path: '/src/r-wt/gone', branch: 'gone', prunable: '' }),
    worktree({ path: '/src/r-wt/agent', detached: true, head: 'f'.repeat(40), status: { ...clean, untracked: 3 }, activity: at(30) }),
    worktree({ path: '/src/r-wt/hide', branch: 'hide-me', status: { ...clean, changed: 2 }, activity: at(40) }),
    worktree({ path: '/src/r/.claude/worktrees/x', branch: 'x', status: clean, ignored: true, activity: at(50) }),
    worktree({ path: '/src/r-wt/b', branch: 'b', status: clean, activity: at(3) }),
    worktree({ path: '/src/r-wt/c', branch: 'c', status: clean, activity: at(2) }),
    // Same time as c: work in progress first.
    worktree({ path: '/src/r-wt/d', branch: 'd', status: { ...clean, changed: 1 }, activity: at(2) }),
  ];
  const options = { hidden: new Set([worktreeKey('O/r', '/src/r-wt/hide')]), clonePath: '/src/r' };
  const result = listWorktrees('o/R', list, options);
  assert.deepEqual(result.recent.map((w) => w.path), ['/src/r-wt/zeta', '/src/r-wt/alpha', '/src/r-wt/b', '/src/r-wt/d', '/src/r-wt/c']);
  assert.deepEqual(result.more.map((w) => w.path), ['/src/r-wt/agent', '/src/r', '/src/r-wt/old'], 'detached always folds');
  assert.equal(result.hidden, 1);
  assert.equal(result.ignored, 1);
  const shown = listWorktrees('o/r', list, { ...options, showIgnored: true });
  assert.equal(shown.ignored, 0);
  assert.equal(shown.recent[0].path, '/src/r/.claude/worktrees/x');
  // The open worktree always shows, even detached, hidden or ignored.
  for (const open of ['/src/r-wt/agent', '/src/r-wt/hide', '/src/r/.claude/worktrees/x'])
    assert.ok(listWorktrees('o/r', list, { ...options, open }).recent.some((w) => w.path === open), open);
  assert.deepEqual(reposWithoutClone(['o/a', 'O/B', 'o/c'], [{ repo: 'o/b' }]), ['o/a', 'o/c']);
});

void test('activity is the latest known time, from status paths capped at 50', () => {
  assert.equal(lastActivity({ commit: 10, index: 30, paths: [20, undefined] }), 30);
  assert.equal(lastActivity({ commit: 10, paths: [50] }), 50);
  assert.equal(lastActivity({ paths: [undefined, Number.NaN] }), undefined);
  const status = ['# branch.oid ' + 'a'.repeat(40), '1 .M N... 100644 100644 100644 ' + 'b'.repeat(40) + ' ' + 'b'.repeat(40) + ' src/a b.ts', '2 R. N... 100644 100644 100644 ' + 'c'.repeat(40) + ' ' + 'c'.repeat(40) + ' R100 new.ts', 'old.ts', '? notes/', ''].join('\0');
  assert.deepEqual(statusPaths(status), ['src/a b.ts', 'new.ts', 'notes/']);
  assert.equal(statusPaths(Array.from({ length: 80 }, (_, i) => `? f${i}`).join('\0')).length, 50);
});

void test('rows go by folder relative to the clone’s parent folder', () => {
  assert.equal(worktreeFolderLabel('/Users/me/gnosis', '/Users/me/gnosis'), 'gnosis');
  assert.equal(worktreeFolderLabel('/Users/me/gnosis-wt/local-work-explain', '/Users/me/gnosis'), 'gnosis-wt/local-work-explain');
  assert.equal(worktreeFolderLabel('/Users/me/gnosis/.claude/worktrees/a', '/Users/me/gnosis/'), 'gnosis/.claude/worktrees/a');
  assert.equal(worktreeFolderLabel('/private/tmp/agent-7f3a', '/Users/me/gnosis'), '/private/tmp/agent-7f3a');
});

void test('the service reads real worktrees: status, upstream and base counts, detached and locked', async () => {
  const origin = tmp('origin');
  git(origin, 'init', '--bare', '-b', 'main');
  const clone = tmp('clone');
  git(clone, 'init', '-b', 'main');
  git(clone, 'remote', 'add', 'origin', origin);
  fs.writeFileSync(path.join(clone, 'a.txt'), 'one\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-m', 'one');
  git(clone, 'push', '-u', 'origin', 'main');
  git(clone, 'remote', 'set-head', 'origin', 'main');
  const feature = path.join(tmp('wt'), 'feature');
  git(clone, 'worktree', 'add', '-b', 'feature', feature);
  fs.writeFileSync(path.join(feature, 'b.txt'), 'two\n');
  git(feature, 'add', '.');
  git(feature, 'commit', '-m', 'two');
  fs.writeFileSync(path.join(feature, 'a.txt'), 'changed\n');
  fs.writeFileSync(path.join(feature, 'untracked.txt'), 'new\n');
  fs.writeFileSync(path.join(feature, '.gitignore'), 'ignored.log\n');
  fs.writeFileSync(path.join(feature, 'ignored.log'), 'x\n');
  const detached = path.join(tmp('wt'), 'agent');
  git(clone, 'worktree', 'add', '--detach', detached, 'main');
  git(clone, 'worktree', 'lock', detached);
  const gone = path.join(tmp('wt'), 'gone');
  git(clone, 'worktree', 'add', '-b', 'gone', gone);
  fs.rmSync(gone, { recursive: true, force: true });

  const changes: number[] = [];
  const service = createLocalWorkService({
    clones: () => [{ repo: 'o/r', path: clone, remote: 'origin' }],
    onChange: (snapshot) => changes.push(snapshot.repos.length),
    fetchIntervalMs: Infinity,
  });
  const snapshot = await service.refresh('open');
  assert.equal(snapshot.refreshing, false);
  const [repo] = snapshot.repos;
  assert.equal(repo.defaultBranch, 'origin/main');
  const byPath = new Map(repo.worktrees.map((w) => [w.path, w]));
  assert.equal(byPath.get(clone)?.main, true);
  assert.equal(byPath.get(clone)?.status?.upstream, 'origin/main');
  const work = byPath.get(feature);
  assert.ok(work);
  assert.equal(work.branch, 'feature');
  // a.txt modified, .gitignore and untracked.txt untracked; ignored.log is not counted.
  assert.deepEqual([work.status?.changed, work.status?.untracked], [1, 2]);
  assert.deepEqual(work.base, { ref: 'origin/main', ahead: 1, behind: 0 });
  assert.equal(unpushedCount(work), 1);
  const agent = byPath.get(detached);
  assert.ok(agent);
  assert.equal(agent.detached, true);
  assert.equal(agent.locked, '');
  assert.ok(byPath.get(gone)?.prunable !== undefined, 'a deleted worktree folder is prunable');
  assert.equal(byPath.get(gone)?.status, undefined);
  // The feature worktree was edited last; the detached one folds.
  const listed = listWorktrees('o/r', repo.worktrees, { hidden: new Set() });
  assert.equal(listed.recent[0].path, feature);
  assert.ok((work.activity ?? 0) >= (byPath.get(clone)?.activity ?? 0));
  assert.deepEqual(listed.more.map((w) => w.path), [detached]);
  assert.ok(changes.length >= 2, 'refreshing, then the result');
  service.dispose();
});

void test('refreshes coalesce: one pass at a time, one queued pass for everyone waiting, polls dropped', async () => {
  let release!: () => void;
  let gate = new Promise<void>((resolve) => (release = resolve));
  const calls: string[][] = [];
  const fake: LocalGitRunner = async (_cwd, args) => {
    calls.push(args);
    if (args[0] === 'worktree') {
      await gate;
      return 'worktree /r\0HEAD ' + 'a'.repeat(40) + '\0branch refs/heads/main\0\0';
    }
    if (args[0] === 'symbolic-ref') return 'origin/main\n';
    if (args[0] === 'status') return '# branch.oid ' + 'a'.repeat(40) + '\0# branch.head main\0';
    if (args[0] === 'rev-list') return '0\t0\n';
    if (args.includes('fetch')) return '';
    throw new Error(`unexpected ${args.join(' ')}`);
  };
  let clock = 0;
  const service = createLocalWorkService({ clones: () => [{ repo: 'o/r', path: '/r', remote: 'origin' }], git: fake, now: () => clock, fetchIntervalMs: 1_000, focusGapMs: 100 });
  const first = service.refresh('open');
  // Past the focus gap, so the focus request is not dropped but joins the queued pass.
  clock = 200;
  const second = service.refresh('manual');
  const third = service.refresh('focus');
  const poll = service.refresh('poll');
  assert.equal(service.passes(), 1);
  await poll;
  release();
  await Promise.all([first, second, third]);
  assert.equal(service.passes(), 2, 'the three requests share one queued pass');
  // The open pass fetched (first fetch is due); the queued pass came from a manual refresh, so it fetched again.
  assert.equal(calls.filter((args) => args.includes('fetch')).length, 2);
  gate = Promise.resolve();
  // The queued pass started at 200: a focus 50 ms later is dropped.
  clock = 250;
  await service.refresh('focus');
  assert.equal(service.passes(), 2, 'focus right after a pass is dropped');
  clock = 500;
  await service.refresh('poll');
  assert.equal(service.passes(), 3);
  assert.equal(calls.filter((args) => args.includes('fetch')).length, 2, 'polls never fetch');
  service.dispose();
});

void test('a clone that cannot be read reports its error and keeps the others', async () => {
  const fake: LocalGitRunner = (cwd, args) => Promise.resolve().then(() => {
    if (cwd === '/broken') throw new Error('not a git repository');
    if (args[0] === 'worktree') return 'worktree /ok\nHEAD ' + 'b'.repeat(40) + '\nbranch refs/heads/main\n';
    if (args[0] === 'status') throw new Error('Git took too long to answer.');
    throw new Error('no');
  });
  const service = createLocalWorkService({
    clones: () => [{ repo: 'o/broken', path: '/broken', remote: 'origin' }, { repo: 'o/ok', path: '/ok', remote: 'origin' }],
    git: fake,
  });
  const snapshot = await service.refresh('open');
  assert.equal(snapshot.repos[0].error, 'not a git repository');
  assert.equal(snapshot.repos[1].worktrees[0].error, 'Git took too long to answer.');
  assert.equal(isActiveWorktree(snapshot.repos[1].worktrees[0]), true);
  service.dispose();
});

void test('an upstream deleted on the remote counts unpushed against the base', () => {
  const gone = worktree({ path: '/g', status: { ...clean, upstream: 'origin/g' }, base: { ref: 'origin/main', ahead: 4, behind: 0 } });
  assert.equal(unpushedCount(gone), 4);
});

void test('the limiter never runs more than its count, even when callers arrive as a slot frees', async () => {
  const limit = createLimiter(2);
  let active = 0;
  let peak = 0;
  const task = (delay: number) =>
    limit(async () => {
      active++;
      peak = Math.max(peak, active);
      for (let i = 0; i < delay; i++) await Promise.resolve();
      active--;
    });
  const burst: Promise<void>[] = [];
  for (let i = 0; i < 12; i++) {
    burst.push(task(i % 3));
    // A new caller right after a task settles races the waiter for the freed slot.
    void burst[i].then(() => burst.push(task(1)));
  }
  // Settled tasks push late callers onto the list; wait until it stops growing.
  for (let awaited = -1; awaited !== burst.length; ) {
    awaited = burst.length;
    await Promise.all(burst);
  }
  assert.equal(burst.length, 24, 'Every late caller ran');
  assert.equal(peak, 2);
});

void test('dispose stops queued Git work and publishes nothing more', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let disposedAt = -1;
  let listing!: () => void;
  const listed = new Promise<void>((resolve) => (listing = resolve));
  const calls: { args: string[]; aborted: boolean }[] = [];
  const fake: LocalGitRunner = async (_cwd, args, options) => {
    calls.push({ args, aborted: !!options?.signal?.aborted });
    if (args[0] === 'worktree') {
      listing();
      await gate;
      return ['worktree /a', 'HEAD ' + 'a'.repeat(40), 'branch refs/heads/main', '', 'worktree /b', 'HEAD ' + 'b'.repeat(40), 'branch refs/heads/b', ''].join('\n');
    }
    return '';
  };
  const published: number[] = [];
  const service = createLocalWorkService({
    clones: () => [{ repo: 'o/r', path: '/a', remote: 'origin' }],
    git: fake,
    concurrency: 1,
    onChange: () => published.push(calls.length),
  });
  const pass = service.refresh('open');
  // The pass is inside its worktree listing, with the rest of its Git work queued behind it.
  await listed;
  service.dispose();
  disposedAt = calls.length;
  const publishedBefore = published.length;
  release();
  await pass;
  assert.equal(calls.length, disposedAt, 'no Git process starts after dispose');
  assert.equal(published.length, publishedBefore, 'nothing is published after dispose');
});

void test('a fork and its upstream sharing one clone folder keep their own default branch and fetch their own remote', async () => {
  const fetches: string[][] = [];
  const fake: LocalGitRunner = (_cwd, args) =>
    Promise.resolve().then(() => {
      if (args[0] === 'version') return 'git version 2.45.0\n';
      if (args[0] === 'worktree') return 'worktree /c\0HEAD ' + 'c'.repeat(40) + '\0branch refs/heads/main\0\0';
      if (args[0] === 'symbolic-ref') return `${/refs\/remotes\/([^/]+)\/HEAD/.exec(args[3])?.[1] ?? ''}/main\n`;
      if (args.includes('fetch')) {
        fetches.push(args);
        return '';
      }
      return '';
    });
  const service = createLocalWorkService({
    clones: () => [
      { repo: 'me/r', path: '/c', remote: 'origin' },
      { repo: 'up/r', path: '/c', remote: 'upstream' },
    ],
    git: fake,
  });
  const snapshot = await service.refresh('manual');
  assert.deepEqual(snapshot.repos.map((repo) => repo.defaultBranch), ['origin/main', 'upstream/main']);
  assert.deepEqual(fetches.map((args) => args.slice(-2)).sort(), [['origin', 'main'], ['upstream', 'main']]);
  service.dispose();
});

void test('older Git: worktree list without -z, fetch without --no-write-fetch-head', async () => {
  for (const [version, quiet] of [['2.30.1', true], ['2.25.0', false]] as const) {
    const calls: string[][] = [];
    const fake: LocalGitRunner = (_cwd, args) =>
      Promise.resolve().then(() => {
        calls.push(args);
        if (args[0] === 'version') return `git version ${version}\n`;
        if (args[0] === 'worktree') {
          if (args.includes('-z')) throw new Error('error: unknown switch `z`');
          return 'worktree /c\nHEAD ' + 'c'.repeat(40) + '\nbranch refs/heads/main\n';
        }
        if (args[0] === 'symbolic-ref') return 'origin/main\n';
        return '';
      });
    const service = createLocalWorkService({ clones: () => [{ repo: 'o/r', path: '/c', remote: 'origin' }], git: fake });
    const snapshot = await service.refresh('manual');
    assert.equal(snapshot.repos[0].error, undefined);
    assert.equal(snapshot.repos[0].worktrees[0].branch, 'main');
    assert.ok(!calls.some((args) => args[0] === 'worktree' && args.includes('-z')), 'no -z before 2.36');
    assert.equal(calls.find((args) => args.includes('fetch'))?.includes('--no-write-fetch-head'), quiet);
    service.dispose();
  }
});

void test('a fetch uses SSH BatchMode only when the reader set no SSH command of their own', () => {
  assert.equal(batchSshAllowed({}, undefined), true);
  assert.equal(batchSshAllowed({}, ''), true);
  assert.equal(batchSshAllowed({ GIT_SSH_COMMAND: 'ssh -i key' }, undefined), false);
  assert.equal(batchSshAllowed({ GIT_SSH: '/usr/bin/plink' }, undefined), false);
  assert.equal(batchSshAllowed({}, 'ssh -F ~/.ssh/work'), false);
  assert.equal(localGitEnvironment().GIT_SSH_COMMAND, process.env.GIT_SSH_COMMAND, 'other commands never touch SSH');
});

void test('a background fetch turns off automatic gc and maintenance', async () => {
  const calls: string[][] = [];
  const fake: LocalGitRunner = (_cwd, args) =>
    Promise.resolve().then(() => {
      calls.push(args);
      if (args[0] === 'version') return 'git version 2.45.0\n';
      if (args[0] === 'worktree') return 'worktree /c\0HEAD ' + 'c'.repeat(40) + '\0branch refs/heads/main\0\0';
      if (args[0] === 'symbolic-ref') return 'origin/main\n';
      return '';
    });
  const service = createLocalWorkService({ clones: () => [{ repo: 'o/r', path: '/c', remote: 'origin' }], git: fake });
  await service.refresh('manual');
  const fetch = calls.find((args) => args.includes('fetch'));
  assert.deepEqual(fetch?.slice(0, 5), ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch']);
  service.dispose();
});

void test('worktrees inside the clone that its .gitignore ignores are marked; others never are', async () => {
  const clone = tmp('ignore');
  git(clone, 'init', '-b', 'main');
  fs.writeFileSync(path.join(clone, '.gitignore'), '.worktrees/\n.claude/\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-m', 'one');
  const agent = path.join(clone, '.claude', 'worktrees', 'agent-x');
  const dotted = path.join(clone, '.worktrees', 'x');
  const inside = path.join(clone, 'scratch');
  const outside = path.join(tmp('ignore-wt'), 'feature');
  git(clone, 'worktree', 'add', '--detach', agent);
  git(clone, 'worktree', 'add', '-b', 'x', dotted);
  git(clone, 'worktree', 'add', '-b', 'scratch', inside);
  git(clone, 'worktree', 'add', '-b', 'feature', outside);
  const service = createLocalWorkService({ clones: () => [{ repo: 'o/r', path: clone, remote: 'origin' }], fetchIntervalMs: Infinity });
  const [repo] = (await service.refresh('open')).repos;
  const ignored = Object.fromEntries(repo.worktrees.map((w) => [w.path, !!w.ignored]));
  assert.deepEqual(ignored, { [clone]: false, [agent]: true, [dotted]: true, [inside]: false, [outside]: false });
  assert.ok(repo.worktrees.every((w) => typeof w.activity === 'number'), 'every readable worktree has an activity time');
  const listed = listWorktrees('o/r', repo.worktrees, { hidden: new Set(), clonePath: clone });
  assert.equal(listed.ignored, 2);
  service.dispose();
});

void test('showing ignored worktrees is saved per repository and starts from what is saved', () => {
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) };
  assert.equal(loadShowIgnored(storage).size, 0);
  setShowIgnored('O/R', true, storage);
  // Another window saved a repository meanwhile: both are kept.
  saved.set('gnosis-local-work-show-ignored:v1', JSON.stringify([...(JSON.parse(saved.get('gnosis-local-work-show-ignored:v1') ?? '[]') as string[]), 'o/other']));
  setShowIgnored('o/third', true, storage);
  assert.deepEqual([...loadShowIgnored(storage)].sort(), ['o/other', 'o/r', 'o/third']);
  setShowIgnored('o/r', false, storage);
  assert.deepEqual([...loadShowIgnored(storage)].sort(), ['o/other', 'o/third']);
});

void test('worktree folders take one canonical form, the same on Windows', () => {
  assert.equal(canonicalPath('C:/Users/me/gnosis-wt/x', path.win32), 'C:\\Users\\me\\gnosis-wt\\x');
  assert.equal(canonicalPath('C:\\Users\\me\\gnosis-wt\\x', path.win32), 'C:\\Users\\me\\gnosis-wt\\x');
  assert.equal(canonicalPath(canonicalPath('C:/a/./b/../c', path.win32), path.win32), 'C:\\a\\c');
  assert.equal(canonicalPath('/src/r/../r-wt/x', path.posix), '/src/r-wt/x');
});

void test('a failed git version is asked again on the next pass', async () => {
  let versions = 0;
  const lists: string[][] = [];
  const fake: LocalGitRunner = (_cwd, args) => {
    if (args[0] === 'version') return ++versions === 1 ? Promise.reject(new Error('busy')) : Promise.resolve('git version 2.45.0');
    if (args[0] === 'worktree') {
      lists.push(args);
      return Promise.resolve('worktree /r\0HEAD ' + 'a'.repeat(40) + '\0branch refs/heads/main\0\0');
    }
    if (args[0] === 'status') return Promise.resolve('# branch.oid ' + 'a'.repeat(40) + '\0# branch.head main\0');
    return Promise.reject(new Error('not in this test'));
  };
  const service = createLocalWorkService({ clones: () => [{ repo: 'o/r', path: '/r', remote: 'origin' }], git: fake, fetchIntervalMs: Infinity, focusGapMs: 0 });
  await service.refresh('open');
  await service.refresh('manual');
  assert.equal(versions, 2);
  assert.deepEqual(lists.map((args) => args.includes('-z')), [false, true], 'old format once, then -z');
  service.dispose();
});
