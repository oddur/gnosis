import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  branchSlug,
  chooseWorktreeFolder,
  cleanAndPushed,
  normalizeWorktreeSetup,
  planCheckout,
  pullPlan,
  stackTopMember,
  statusFiles,
  suggestSetupCommand,
  syncLabel,
  validSetupFile,
  validWorktreePr,
  worktreePrFor,
  type WorktreePr,
} from '../lib/pr-worktree';
import { listedWorktree, parseBranchPrs, type LocalWorkSnapshot } from '../lib/local-work';
import { linkPrWorktrees, worktreeForPr } from '../lib/local-pr-link';
import {
  chooseRemote,
  cloneProgress,
  copySetupFiles,
  createPrWorktreeService,
  matchingRemotes,
  parseRemotes,
  repositoryUrl,
  worktreeParent,
} from '../src/pr-worktree-service';
import { createLocalWorkService } from '../src/local-work-service';
import type { LocalCloneEntry } from '../lib/local-clone';
import { canonicalFolder, folderKey, sameFolder } from '../lib/canonical-path';
import { runLocalGit, type LocalGitRunner } from '../lib/local-work-git';

const env: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
// The service runs Git with the process environment: the same identity and no global config there too.
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 'Dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// The canonical form the service returns (lib/canonical-path.ts): Windows' 8.3 names (RUNNER~1) resolved, as Git lists them.
const tmp = (name: string) => canonicalFolder(fs.mkdtempSync(path.join(os.tmpdir(), `gnosis-pr-worktree-${name}-`)));
const write = (dir: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};

const PR: WorktreePr = {
  url: 'https://github.com/acme/app/pull/7',
  number: 7,
  repo: 'acme/app',
  headRepo: 'acme/app',
  headBranch: 'feature/login',
};
const FORK: WorktreePr = { ...PR, url: 'https://github.com/acme/app/pull/8', number: 8, headRepo: 'stranger/app', headBranch: 'main' };

// ── Pure planning ──

void test('validWorktreePr refuses names Git could read as options, and a URL of another repository', () => {
  assert.deepEqual(validWorktreePr(PR), PR);
  assert.equal(validWorktreePr({ ...PR, headBranch: '--upload-pack=evil' }), undefined);
  assert.equal(validWorktreePr({ ...PR, headBranch: 'a..b' }), undefined);
  assert.equal(validWorktreePr({ ...PR, repo: '../x' }), undefined);
  assert.equal(validWorktreePr({ ...PR, url: 'https://github.com/other/app/pull/7' }), undefined);
  assert.equal(validWorktreePr({ ...PR, number: 0 }), undefined);
  assert.equal(validWorktreePr({ ...PR, headSha: 'nope' })?.headSha, undefined);
});

void test('slugs turn / into - and drop what a file system refuses', () => {
  assert.equal(branchSlug('feature/login'), 'feature-login');
  assert.equal(branchSlug('a//b\\c:d'), 'a-b-c-d');
  assert.equal(branchSlug('.hidden/'), 'hidden');
  assert.equal(branchSlug('///', 'pr-7'), 'pr-7');
  assert.ok(branchSlug('x'.repeat(200)).length <= 80);
});

void test('a folder that exists gets -2, -3 and on, and is never reused', () => {
  const taken = new Set(['/w/feature-login', '/w/feature-login-2']);
  const join = (...parts: string[]) => parts.join('/');
  assert.equal(chooseWorktreeFolder('/w', 'feature-login', (f) => taken.has(f), join), '/w/feature-login-3');
  assert.equal(chooseWorktreeFolder('/w', 'new', (f) => taken.has(f), join), '/w/new');
  assert.equal(chooseWorktreeFolder('/w', 'x', () => true, join), undefined);
});

void test('the default worktree folder sits beside the clone, and a setting replaces it', () => {
  assert.equal(worktreeParent('/src/app', undefined, path.posix), '/src/app.worktrees');
  assert.equal(worktreeParent('/src/app/', undefined, path.posix), '/src/app.worktrees');
  assert.equal(worktreeParent('/src/app', '/elsewhere', path.posix), '/elsewhere');
  assert.equal(worktreeParent('/src/app', 'relative', path.posix), '/src/app.worktrees');
});

void test('same-repository PRs: reuse where checked out, check out an existing branch, else track the remote', () => {
  const none = new Map();
  assert.deepEqual(planCheckout({ pr: PR, tracking: true, worktrees: [], branches: none }), {
    kind: 'create',
    branch: 'feature/login',
    fork: false,
    existing: false,
  });
  const existing = new Map([['feature/login', {}]]);
  assert.deepEqual(planCheckout({ pr: PR, tracking: true, worktrees: [{ path: '/c', branch: 'main' }], branches: existing }), {
    kind: 'create',
    branch: 'feature/login',
    fork: false,
    existing: true,
  });
  // Checked out elsewhere (the main checkout included): open that one, never a second checkout.
  assert.deepEqual(
    planCheckout({ pr: PR, tracking: true, worktrees: [{ path: '/c', branch: 'feature/login' }], branches: existing }),
    { kind: 'reuse', path: '/c', branch: 'feature/login' }
  );
  // A prunable record (its folder is gone) holds nothing.
  assert.equal(
    planCheckout({ pr: PR, tracking: true, worktrees: [{ path: '/gone', branch: 'feature/login', prunable: '' }], branches: existing }).kind,
    'create'
  );
  // A branch Gnosis made for another PR is not taken over.
  assert.equal(
    planCheckout({ pr: PR, tracking: true, worktrees: [], branches: new Map([['feature/login', { pr: 'https://github.com/acme/app/pull/1' }]]) }).kind,
    'refuse'
  );
});

void test('fork PRs: a branch named after the head branch, or owner/branch when that name is someone else’s', () => {
  assert.deepEqual(planCheckout({ pr: FORK, tracking: false, worktrees: [], branches: new Map() }), {
    kind: 'create',
    branch: 'main',
    fork: true,
    existing: false,
  });
  // The clone's own main is not the fork's main.
  assert.deepEqual(planCheckout({ pr: FORK, tracking: false, worktrees: [{ path: '/c', branch: 'main' }], branches: new Map([['main', {}]]) }), {
    kind: 'create',
    branch: 'stranger/main',
    fork: true,
    existing: false,
  });
  // Made earlier for this PR: reused, under either name.
  const mine = new Map([['main', {}], ['stranger/main', { pr: FORK.url }]]);
  assert.deepEqual(planCheckout({ pr: FORK, tracking: false, worktrees: [{ path: '/w', branch: 'stranger/main' }], branches: mine }), {
    kind: 'reuse',
    path: '/w',
    branch: 'stranger/main',
  });
  assert.equal(planCheckout({ pr: FORK, tracking: false, worktrees: [], branches: new Map([['main', {}], ['stranger/main', {}]]) }).kind, 'refuse');
});

void test('a fork whose fork is a remote never takes over your own branch of the same name', () => {
  const remoteFork = { pr: FORK, tracking: true, remote: 'stranger' };
  // Your own main, tracking origin/main: not the fork's main. The PR's branch is made as stranger/main.
  assert.deepEqual(
    planCheckout({ ...remoteFork, worktrees: [{ path: '/c', branch: 'main' }], branches: new Map([['main', { upstream: 'origin/main' }]]) }),
    { kind: 'create', branch: 'stranger/main', fork: false, existing: false }
  );
  // An unmarked main that tracks the fork's branch is the PR's.
  assert.deepEqual(
    planCheckout({ ...remoteFork, worktrees: [], branches: new Map([['main', { upstream: 'stranger/main' }]]) }),
    { kind: 'create', branch: 'main', fork: false, existing: true }
  );
  // After Add fork remote, the branch Gnosis made earlier as stranger/main is reused.
  assert.deepEqual(
    planCheckout({ ...remoteFork, worktrees: [{ path: '/w', branch: 'stranger/main' }], branches: new Map([['main', {}], ['stranger/main', { pr: FORK.url, upstream: 'stranger/main' }]]) }),
    { kind: 'reuse', path: '/w', branch: 'stranger/main' }
  );
  // A same-repository PR still takes its own branch as it is.
  assert.deepEqual(planCheckout({ pr: PR, tracking: true, remote: 'origin', worktrees: [], branches: new Map([['feature/login', {}]]) }), {
    kind: 'create',
    branch: 'feature/login',
    fork: false,
    existing: true,
  });
});

void test('a PR whose fork was deleted is a fork, fetched from refs/pull/N/head', () => {
  const member = { url: FORK.url, number: 8, repo: 'acme/app', headRepo: 'acme/app', headBranch: 'main', headSha: 'h', headRepoUnknown: true as const };
  const pr = worktreePrFor(member);
  assert.equal(pr.headRepoUnknown, true);
  assert.equal(worktreePrFor({ ...member, headRepo: '', headRepoUnknown: undefined }).headRepoUnknown, true);
  assert.equal(validWorktreePr(pr)?.headRepoUnknown, true);
  // Even with a remote of the base repository, nothing tracks: refs/pull/N/head.
  assert.deepEqual(chooseRemote([{ name: 'origin', url: 'https://github.com/acme/app.git' }], pr, 'origin'), { remote: 'origin', tracking: false });
  assert.deepEqual(planCheckout({ pr, tracking: false, worktrees: [], branches: new Map([['main', {}]]) }), {
    kind: 'create',
    branch: 'pr-8/main',
    fork: true,
    existing: false,
  });
});

void test('remotes match by URL in https, ssh and .git spellings; the configured remote wins a tie', () => {
  const remotes = parseRemotes(
    [
      'remote.origin.url https://github.com/acme/app.git',
      'remote.mirror.url git@github.com:ACME/app',
      'remote.ssh.url ssh://git@github.com/acme/app.git',
      'remote.fork.url https://github.com/stranger/app',
      'remote.other.url https://github.com.example.org/acme/app',
      'remote.--upload-pack=x.url https://github.com/acme/app',
    ].join('\n')
  );
  assert.deepEqual(matchingRemotes(remotes, 'acme/app'), ['origin', 'mirror', 'ssh']);
  assert.deepEqual(chooseRemote(remotes, PR, 'mirror'), { remote: 'mirror', tracking: true });
  assert.deepEqual(chooseRemote(remotes, PR, 'upstream'), { remote: 'origin', tracking: true });
  // A fork whose remote is there tracks it; without one, the base repository serves refs/pull/N/head.
  assert.deepEqual(chooseRemote(remotes, FORK, 'origin'), { remote: 'fork', tracking: true });
  assert.deepEqual(chooseRemote(remotes.filter((r) => r.name !== 'fork'), FORK, 'origin'), { remote: 'origin', tracking: false });
  // Nothing matches: the reader picks.
  const unrelated = [{ name: 'origin', url: 'https://gitlab.com/acme/app.git' }];
  assert.equal(chooseRemote(unrelated, PR, 'origin'), undefined);
  assert.deepEqual(chooseRemote(unrelated, PR, 'origin', 'origin'), { remote: 'origin', tracking: true });
  assert.equal(repositoryUrl('stranger/app', 'git@github.com:acme/app.git'), 'git@github.com:stranger/app.git');
  assert.equal(repositoryUrl('stranger/app', 'https://github.com/acme/app'), 'https://github.com/stranger/app.git');
});

void test('pull is fast-forward only, and off when uncommitted changes touch incoming files', () => {
  const base = { onBranch: true, busy: false, dirty: [] as string[], incoming: ['a.ts'] };
  assert.deepEqual(pullPlan({ ...base, ahead: 0, behind: 2 }), { state: 'behind', canPull: true });
  assert.deepEqual(pullPlan({ ...base, ahead: 1, behind: 2 }), { state: 'diverged', canPull: false });
  assert.deepEqual(pullPlan({ ...base, ahead: 1, behind: 0 }), { state: 'ahead', canPull: false });
  assert.deepEqual(pullPlan({ ...base, ahead: 0, behind: 0 }), { state: 'up-to-date', canPull: false });
  // A dirty file the pull does not touch is carried along; one it touches turns Pull off, with the file named.
  assert.equal(pullPlan({ ...base, ahead: 0, behind: 2, dirty: ['b.ts'] }).canPull, true);
  const blocked = pullPlan({ ...base, ahead: 0, behind: 2, dirty: ['a.ts', 'b.ts'] });
  assert.equal(blocked.canPull, false);
  assert.match(blocked.reason ?? '', /a\.ts/);
  assert.equal(pullPlan({ ...base, ahead: 0, behind: 2, onBranch: false }).canPull, false);
  assert.equal(pullPlan({ ...base, ahead: 0, behind: 2, busy: true }).canPull, false);
  assert.equal(syncLabel({ state: 'behind', ahead: 0, behind: 1 }), 'PR has 1 new commit');
  assert.equal(syncLabel({ state: 'diverged', ahead: 2, behind: 3 }), 'Diverged: 2 here, 3 on GitHub');
  assert.equal(syncLabel({ state: 'ahead', ahead: 2, behind: 0 }), '');
});

void test('setup: the lockfile suggests a command, and settings keep only safe values', () => {
  assert.equal(suggestSetupCommand(['package.json', 'package-lock.json']), 'npm ci');
  assert.equal(suggestSetupCommand(['pnpm-lock.yaml', 'package-lock.json']), 'pnpm install --frozen-lockfile');
  assert.equal(suggestSetupCommand(['yarn.lock', '.yarnrc.yml']), 'yarn install --immutable');
  assert.equal(suggestSetupCommand(['yarn.lock']), 'yarn install --frozen-lockfile');
  assert.equal(suggestSetupCommand(['uv.lock']), 'uv sync --frozen');
  assert.equal(suggestSetupCommand(['Cargo.lock']), 'cargo fetch');
  assert.equal(suggestSetupCommand(['README.md']), undefined);
  assert.ok(validSetupFile('.env') && validSetupFile('config/local.json'));
  for (const bad of ['/etc/passwd', '../x', 'a/../b', '.git/config', 'C:/x', '']) assert.equal(validSetupFile(bad), false, bad);
  assert.deepEqual(
    normalizeWorktreeSetup(
      { worktreeFolder: 'relative', setupFiles: ['.env', '.env', '../x', 7], setupCommand: 'npm ci\nrm -rf /' },
      (value: string) => path.posix.isAbsolute(value)
    ),
    { setupFiles: ['.env'] }
  );
  assert.deepEqual(normalizeWorktreeSetup({ worktreeFolder: '/w', setupCommand: ' npm ci ' }, (value) => path.posix.isAbsolute(value)), {
    worktreeFolder: '/w',
    setupCommand: 'npm ci',
  });
});

void test('status lists and branch markers parse', () => {
  const status = ['# branch.oid x', '1 .M N... 100644 100644 100644 a b src/a.ts', '2 R. N... 100644 100644 100644 a b R100 new.ts', 'old.ts', 'u UU N... 1 1 1 1 a b c conflict.ts', '? notes.md', ''].join('\0');
  assert.deepEqual(statusFiles(status), { changed: ['src/a.ts', 'new.ts', 'old.ts', 'conflict.ts'], untracked: ['notes.md'], conflicted: 1 });
  assert.deepEqual(
    [...parseBranchPrs('branch.feature/a.b.gnosis-pr https://github.com/acme/app/pull/7\nbranch.x.gnosis-pr javascript:alert(1)\n')],
    [['feature/a.b', 'https://github.com/acme/app/pull/7']]
  );
  assert.equal(cloneProgress('Receiving objects:  45% (450/1000), 1.2 MiB'), 'Receiving objects: 45%');
  assert.equal(cloneProgress('remote: Counting objects: 100% (5/5), done.'), 'Counting objects: 100%');
  assert.equal(cloneProgress('Cloning into x...'), undefined);
});

void test('a stack offers its top PR; a merged PR’s worktree is ready to remove only when clean and pushed', () => {
  const members = [{ url: 'a' }, { url: 'b' }, { url: 'c' }];
  assert.equal(stackTopMember(members, [{ parent: 'a', child: 'b' }, { parent: 'b', child: 'c' }])?.url, 'c');
  const clean = { status: { changed: 0, untracked: 0, conflicted: 0, upstream: 'origin/x', ahead: 0 } };
  assert.equal(cleanAndPushed(clean), true);
  assert.equal(cleanAndPushed({ status: { ...clean.status, ahead: 1 } }), false);
  assert.equal(cleanAndPushed({ status: { ...clean.status, untracked: 1 } }), false);
  assert.equal(cleanAndPushed({ ...clean, main: true }), false);
  const fork = { status: { changed: 0, untracked: 0, conflicted: 0, oid: 'f'.repeat(40) } };
  assert.equal(cleanAndPushed(fork, 'f'.repeat(40)), true);
  assert.equal(cleanAndPushed(fork, 'e'.repeat(40)), false);
});

void test('a fork PR’s worktree links to its PR through the branch marker', () => {
  const snapshot: LocalWorkSnapshot = {
    refreshing: false,
    repos: [{ repo: 'acme/app', clonePath: '/c', remote: 'origin', worktrees: [{ path: '/w', branch: 'stranger/main', main: false, detached: false, pr: FORK.url, status: { changed: 0, untracked: 0, conflicted: 0 } }] }],
  };
  const known = [{ ...FORK, baseBranch: 'main', baseSha: 'b', headSha: 'h', state: 'open' as const, merged: false, updatedAt: '2026-01-01' }];
  assert.equal(linkPrWorktrees(snapshot, known).get(FORK.url)?.path, '/w');
  assert.equal(worktreeForPr(snapshot, FORK)?.worktree.path, '/w');
});

// ── Real Git: the service on a synthetic origin and clone ──

/** origin with main, feature/login and pull/8/head (a fork's PR); a clone; the service over a real Local work pass. */
function setup(options: { setupFiles?: string[]; setupCommand?: string; worktreeFolder?: string } = {}, runner?: LocalGitRunner) {
  const root = tmp('repo');
  const origin = path.join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = path.join(root, 'app');
  git(root, 'clone', '-q', origin, clone);
  write(clone, 'a.ts', 'one\n');
  write(clone, '.gitignore', '.env\nnode_modules/\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'base');
  git(clone, 'push', '-q', 'origin', 'HEAD:main');
  git(clone, 'checkout', '-q', '-b', 'feature/login');
  write(clone, 'login.ts', 'login\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'login');
  git(clone, 'push', '-q', 'origin', 'feature/login');
  // A fork's PR: its head lives at refs/pull/8/head on the base repository, as GitHub keeps it.
  git(clone, 'checkout', '-q', '-b', 'fork-work', 'main');
  write(clone, 'fork.ts', 'fork\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'fork work');
  git(clone, 'push', '-q', 'origin', 'fork-work:refs/pull/8/head');
  git(clone, 'checkout', '-q', 'main');
  git(clone, 'branch', '-q', '-D', 'feature/login', 'fork-work');
  // The remote's URL as GitHub's: the service matches remotes by URL. The fetch goes to the folder through insteadOf.
  git(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git');
  git(clone, 'config', `url.${origin}.insteadOf`, 'https://github.com/acme/app.git');
  write(clone, '.env', 'SECRET=1\n');
  const entry: LocalCloneEntry = { repo: 'acme/app', path: clone, remote: 'origin', ...options };
  const localWork = createLocalWorkService({ clones: () => [entry], fetchIntervalMs: Infinity });
  // As main's knownWorktree: one canonical form, case ignored on Windows.
  const listed = (repo: unknown, folder: unknown) => listedWorktree(localWork.snapshot(), repo, folder, (value) => canonicalFolder(value), (value) => folderKey(value));
  const closed: string[] = [];
  const service = createPrWorktreeService({
    clones: () => [entry],
    snapshot: () => localWork.snapshot(),
    listed,
    refresh: () => localWork.refresh('poll'),
    closeTerminals: (folder) => {
      closed.push(folder);
      return 0;
    },
    fetchIntervalMs: 0,
    ...(runner ? { git: runner } : {}),
  });
  return { root, origin, clone, entry, localWork, service, closed };
}

void test('Open in worktree creates a tracking worktree beside the clone, copies setup files, and Local work lists it', async () => {
  const { root, clone, service, localWork } = setup({ setupFiles: ['.env', 'missing.txt'], setupCommand: 'npm ci' });
  try {
    // A folder of that name exists already: the worktree goes to -2 and the folder is left alone.
    write(path.join(root, 'app.worktrees', 'feature-login'), 'mine.txt', 'keep me\n');
    const result = await service.open({ pr: PR });
    if (result.status !== 'opened') throw new Error(JSON.stringify(result));
    assert.equal(result.path, path.join(root, 'app.worktrees', 'feature-login-2'));
    assert.equal(fs.readFileSync(path.join(root, 'app.worktrees', 'feature-login', 'mine.txt'), 'utf8'), 'keep me\n');
    assert.equal(result.created, true);
    assert.equal(result.setupCommand, 'npm ci');
    assert.deepEqual(result.copied, ['.env']);
    assert.deepEqual(result.skipped.map((entry) => entry.path), ['missing.txt']);
    assert.equal(fs.lstatSync(path.join(result.path, '.env')).isSymbolicLink(), false);
    assert.equal(git(result.path, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/feature/login');
    assert.equal(git(clone, 'config', '--get', 'branch.feature/login.gnosis-pr'), PR.url);
    const listed = localWork.snapshot().repos.at(0)?.worktrees.find((w) => w.path === result.path);
    assert.ok(listed, 'Local work lists it');
    assert.equal(listed.branch, 'feature/login');
    assert.equal(listed.pr, PR.url, 'Local work reads the marker');
    // Again: the worktree that has the branch opens; nothing new is made.
    const again = await service.open({ pr: PR });
    assert.equal(again.status === 'opened' && again.created, false);
    assert.equal(again.status === 'opened' && again.path, result.path);
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('a fork PR is fetched from refs/pull/N/head into a local branch, with no new remote', async () => {
  const { root, clone, service, localWork } = setup();
  try {
    const result = await service.open({ pr: FORK });
    if (result.status !== 'opened') throw new Error(JSON.stringify(result));
    // The clone's own main is not the fork's: the branch is named after the head owner.
    assert.equal(result.branch, 'stranger/main');
    assert.equal(result.fork, true);
    assert.ok(fs.existsSync(path.join(result.path, 'fork.ts')));
    assert.equal(git(clone, 'remote'), 'origin', 'no remote was added');
    assert.equal(git(clone, 'rev-parse', 'refs/gnosis/pull/8/head'), git(result.path, 'rev-parse', 'HEAD'));
    // On GitHub already: nothing unpushed, so a removal has nothing to lose.
    const removal = await service.removalCheck('acme/app', result.path);
    assert.equal(removal.counts.unpushed, 0);
    const sync = await service.sync('acme/app', result.path, FORK, 'manual');
    assert.equal(sync.state, 'up-to-date');
    assert.equal(sync.forkWithoutRemote, true);
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('removal refuses the main checkout and dirty work, needs the state the reader saw, then deletes only a pushed branch', async () => {
  const { root, clone, service, localWork, closed } = setup();
  try {
    const opened = await service.open({ pr: PR });
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened));
    const folder = opened.path;
    const main = await service.removalCheck('acme/app', clone);
    assert.match(main.refusal ?? '', /main checkout/);
    assert.equal((await service.remove('acme/app', clone, { force: true, token: main.token })).status, 'failed');
    // Uncommitted, untracked and unpushed work: listed, and refused without a forced second confirmation.
    write(folder, 'a.ts', 'changed\n');
    write(folder, 'notes.md', 'mine\n');
    write(folder, 'node_modules/x/index.js', 'ignored\n');
    write(folder, 'login.ts', 'login v2\n');
    git(folder, 'add', 'login.ts');
    git(folder, 'commit', '-q', '-m', 'local only');
    const dirty = await service.removalCheck('acme/app', folder);
    assert.deepEqual(dirty.uncommitted, ['a.ts']);
    assert.deepEqual(dirty.untracked, ['notes.md'], 'ignored files are not listed as work');
    assert.equal(dirty.counts.unpushed, 1);
    assert.equal(dirty.unpushed[0].subject, 'local only');
    assert.equal((await service.remove('acme/app', folder, {})).status, 'blocked');
    assert.equal((await service.remove('acme/app', folder, { force: true, token: 'stale' })).status, 'blocked');
    // A change after the reader looked: their token no longer removes it.
    write(folder, 'later.md', 'new\n');
    assert.equal((await service.remove('acme/app', folder, { force: true, token: dirty.token })).status, 'blocked');
    assert.ok(fs.existsSync(path.join(folder, 'later.md')));
    // Clean again (committed work dropped from HEAD, files restored): the plain removal works.
    fs.rmSync(path.join(folder, 'notes.md'));
    fs.rmSync(path.join(folder, 'later.md'));
    git(folder, 'checkout', '--', 'a.ts');
    git(folder, 'reset', '-q', '--hard', 'origin/feature/login');
    const clean = await service.removalCheck('acme/app', folder);
    assert.equal(clean.counts.uncommitted + clean.counts.untracked + clean.counts.unpushed, 0);
    const removed = await service.remove('acme/app', folder, {});
    assert.deepEqual(removed, { status: 'removed', branch: 'feature/login', closedTerminals: 0 });
    assert.deepEqual(closed, [folder], 'its terminals closed first');
    assert.equal(fs.existsSync(folder), false);
    // The branch: every commit is on origin, so it goes, with its marker.
    assert.deepEqual(await service.deleteBranch('acme/app', 'feature/login'), { status: 'deleted' });
    assert.equal(git(clone, 'branch', '--list', 'feature/login'), '');
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('a squash-merged PR whose branch was deleted: commits up to the PR head count as pushed', async () => {
  const { root, clone, service, localWork } = setup();
  try {
    const opened = await service.open({ pr: PR });
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened));
    write(opened.path, 'login.ts', 'final\n');
    git(opened.path, 'commit', '-q', '-am', 'last review fix');
    git(opened.path, 'push', '-q', 'origin', 'HEAD:feature/login');
    const head = git(opened.path, 'rev-parse', 'HEAD');
    // GitHub deletes the branch after the squash merge; a prune drops it here too.
    git(clone, 'push', '-q', 'origin', '--delete', 'feature/login');
    git(clone, 'fetch', '-q', '--prune', 'origin');
    assert.equal((await service.removalCheck('acme/app', opened.path)).counts.unpushed, 2);
    const merged = await service.removalCheck('acme/app', opened.path, head);
    assert.equal(merged.counts.unpushed, 0);
    // An unknown or malformed SHA changes nothing.
    assert.equal((await service.removalCheck('acme/app', opened.path, 'f'.repeat(40))).counts.unpushed, 2);
    assert.equal((await service.remove('acme/app', opened.path, { prHeadSha: head })).status, 'removed');
    assert.deepEqual(await service.deleteBranch('acme/app', 'feature/login', head), { status: 'deleted' });
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('a forced removal with the state the reader saw discards it; an unpushed branch is kept', async () => {
  const { root, clone, service, localWork } = setup();
  try {
    const opened = await service.open({ pr: PR });
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened));
    write(opened.path, 'login.ts', 'local\n');
    git(opened.path, 'commit', '-q', '-am', 'unpushed');
    write(opened.path, 'scratch.md', 'x\n');
    const removal = await service.removalCheck('acme/app', opened.path);
    assert.equal((await service.remove('acme/app', opened.path, { force: true, token: removal.token })).status, 'removed');
    const kept = await service.deleteBranch('acme/app', 'feature/login');
    assert.equal(kept.status, 'kept');
    assert.match(kept.message, /1 commit is on no remote/);
    assert.notEqual(git(clone, 'branch', '--list', 'feature/login'), '');
    // A branch checked out somewhere is never deleted.
    assert.equal((await service.deleteBranch('acme/app', 'main')).status, 'kept');
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('sync: new commits on the PR fast-forward; overlapping dirty files and diverged branches block Pull', async () => {
  const { root, origin, service, localWork } = setup();
  try {
    const opened = await service.open({ pr: PR });
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened));
    const folder = opened.path;
    // Someone pushes to the PR's branch.
    const other = path.join(root, 'other');
    git(root, 'clone', '-q', '-b', 'feature/login', origin, other);
    write(other, 'login.ts', 'login v2\n');
    git(other, 'commit', '-q', '-am', 'upstream change');
    git(other, 'push', '-q', 'origin', 'feature/login');
    // A poll never fetches: nothing new yet.
    assert.equal((await service.sync('acme/app', folder, PR, 'poll')).state, 'up-to-date');
    const behind = await service.sync('acme/app', folder, PR, 'manual');
    assert.equal(behind.state, 'behind');
    assert.equal(behind.behind, 1);
    assert.equal(behind.canPull, true);
    // An uncommitted edit to the incoming file: Pull is off with the reason.
    write(folder, 'login.ts', 'mine\n');
    const blocked = await service.sync('acme/app', folder, PR, 'poll');
    assert.equal(blocked.canPull, false);
    assert.match(blocked.reason ?? '', /login\.ts/);
    await assert.rejects(service.pull('acme/app', folder, PR, behind.target), /login\.ts/);
    git(folder, 'checkout', '--', 'login.ts');
    // A target the reader did not see is refused.
    await assert.rejects(service.pull('acme/app', folder, PR, 'f'.repeat(40)), /moved/);
    const pulled = await service.pull('acme/app', folder, PR, behind.target ?? '');
    assert.equal(pulled.state, 'up-to-date');
    assert.equal(fs.readFileSync(path.join(folder, 'login.ts'), 'utf8'), 'login v2\n');
    // Both sides move: diverged, and Pull stays off.
    write(folder, 'mine.ts', 'x\n');
    git(folder, 'add', 'mine.ts');
    git(folder, 'commit', '-q', '-m', 'mine');
    write(other, 'login.ts', 'login v3\n');
    git(other, 'commit', '-q', '-am', 'again');
    git(other, 'push', '-q', 'origin', 'feature/login');
    const diverged = await service.sync('acme/app', folder, PR, 'manual');
    assert.deepEqual([diverged.state, diverged.ahead, diverged.behind, diverged.canPull], ['diverged', 1, 1, false]);
    // The reader's Refresh in Local work: the next check fetches, whatever asked for it.
    write(other, 'login.ts', 'login v4\n');
    git(other, 'commit', '-q', '-am', 'once more');
    git(other, 'push', '-q', 'origin', 'feature/login');
    assert.equal((await service.sync('acme/app', folder, PR, 'poll')).behind, 1);
    service.refreshed();
    assert.equal((await service.sync('acme/app', folder, PR, 'poll')).behind, 2);
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('no linked clone, or no matching remote, asks instead of guessing', async () => {
  const { root, clone, service, localWork } = setup();
  try {
    assert.deepEqual(await service.open({ pr: { ...PR, url: 'https://github.com/other/x/pull/1', repo: 'other/x', headRepo: 'other/x' } }), {
      status: 'no-clone',
      repo: 'other/x',
    });
    git(clone, 'remote', 'set-url', 'origin', 'https://gitlab.com/acme/app.git');
    git(clone, 'config', `url.${path.join(root, 'origin.git')}.insteadOf`, 'https://gitlab.com/acme/app.git');
    const ask = await service.open({ pr: PR });
    assert.equal(ask.status, 'choose-remote');
    // The picked remote is kept on the branch: the PR link fetches from it, and nobody is asked again.
    const opened = await service.open({ pr: PR, remote: 'origin' });
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened));
    assert.equal(git(clone, 'config', '--get', 'branch.feature/login.gnosis-remote'), 'origin');
    assert.equal((await service.sync('acme/app', opened.path, PR, 'manual')).state, 'up-to-date');
    const again = await service.open({ pr: PR });
    assert.equal(again.status === 'opened' && again.path, opened.path);
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('setup files are copied, never over an existing file and never through a symlink out of the clone', async () => {
  const from = tmp('from');
  const to = tmp('to');
  const outside = tmp('outside');
  try {
    write(from, '.env', 'A=1\n');
    write(from, 'config/local.json', '{}\n');
    write(to, 'config/local.json', 'theirs\n');
    write(outside, 'secret', 'no\n');
    // Windows needs a privilege to make symlinks: without it, that case is left out.
    let linked = true;
    try {
      fs.symlinkSync(path.join(outside, 'secret'), path.join(from, 'link'));
    } catch {
      linked = false;
    }
    fs.mkdirSync(path.join(from, 'folder'));
    const result = await copySetupFiles(from, to, ['.env', 'config/local.json', ...(linked ? ['link'] : []), 'folder', '../x', 'missing']);
    assert.deepEqual(result.copied, ['.env']);
    assert.deepEqual(
      Object.fromEntries(result.skipped.map((entry) => [entry.path, entry.reason])),
      {
        'config/local.json': 'exists in the worktree',
        ...(linked ? { link: 'points outside the clone' } : {}),
        folder: 'not a file',
        '../x': 'not a path inside the clone',
        missing: 'not in the main checkout',
      }
    );
    assert.equal(fs.readFileSync(path.join(to, 'config/local.json'), 'utf8'), 'theirs\n');
    assert.equal(fs.lstatSync(path.join(to, '.env')).isSymbolicLink(), false);
    assert.equal(fs.existsSync(path.join(to, 'link')), false);
  } finally {
    for (const dir of [from, to, outside]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('a setup file never makes folders through a symlink the branch committed, and a bad file is only skipped', async () => {
  const from = tmp('from2');
  const to = tmp('to2');
  const outside = tmp('outside2');
  try {
    write(from, 'linked/deep/x.env', 'A=1\n');
    write(from, 'config/local.json', '{}\n');
    write(to, 'config', 'a file where a folder would go\n');
    let linked = true;
    try {
      fs.symlinkSync(outside, path.join(to, 'linked'), 'dir');
    } catch {
      linked = false;
    }
    const result = await copySetupFiles(from, to, [...(linked ? ['linked/deep/x.env'] : []), 'config/local.json']);
    assert.deepEqual(result.copied, []);
    assert.deepEqual(
      result.skipped.map((entry) => entry.path),
      [...(linked ? ['linked/deep/x.env'] : []), 'config/local.json']
    );
    assert.equal(fs.existsSync(path.join(outside, 'deep')), false, 'no folder was made outside the worktree');
  } finally {
    for (const dir of [from, to, outside]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('open reports each step as it starts, and Cancel stops the fetch and names the step', async () => {
  // A fetch that waits until it is cancelled, as a slow network would.
  let holdFetch = true;
  const runner: LocalGitRunner = (cwd, args, options) =>
    holdFetch && args.includes('fetch')
      ? new Promise((_, reject) => {
          if (options?.signal?.aborted) reject(new Error('aborted'));
          else options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
      : runLocalGit(cwd, args, options);
  const { root, service, localWork } = setup({ setupFiles: ['.env'] }, runner);
  try {
    const phases: string[] = [];
    const pending = service.open({ pr: PR }, (phase) => {
      phases.push(phase);
      if (phase === 'fetching') service.cancelOpen();
    });
    const cancelled = await pending;
    assert.deepEqual(cancelled, { status: 'failed', message: 'Cancelled.', cancelled: true, phase: 'fetching' });
    assert.deepEqual(phases, ['fetching']);
    assert.equal(fs.existsSync(path.join(root, 'app.worktrees', 'feature-login')), false, 'nothing was checked out');
    holdFetch = false;
    const seen: string[] = [];
    const opened = await service.open({ pr: PR }, (phase) => seen.push(phase));
    assert.equal(opened.status, 'opened');
    assert.deepEqual(seen, ['fetching', 'creating', 'copying']);
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('a forced removal is refused after a further edit to a file the reader already saw listed', async () => {
  const { root, service, localWork } = setup();
  try {
    const opened = await service.open({ pr: PR });
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened));
    write(opened.path, 'login.ts', 'edit one\n');
    write(opened.path, 'notes.md', 'one\n');
    const seen = await service.removalCheck('acme/app', opened.path);
    // Same files listed, new content in both: the token the reader saw no longer removes it.
    write(opened.path, 'login.ts', 'edit two, longer\n');
    write(opened.path, 'notes.md', 'two, longer\n');
    const now = await service.removalCheck('acme/app', opened.path);
    assert.deepEqual([now.uncommitted, now.untracked], [seen.uncommitted, seen.untracked]);
    assert.notEqual(now.token, seen.token);
    assert.equal((await service.remove('acme/app', opened.path, { force: true, token: seen.token })).status, 'blocked');
    assert.equal(fs.readFileSync(path.join(opened.path, 'notes.md'), 'utf8'), 'two, longer\n');
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('a worktree folder reached through a symlink is returned as Git lists it, and is the same worktree everywhere', async () => {
  const outside = tmp('wt-real');
  // The settings' folder is a symlink to another folder (as /var is to /private/var on macOS).
  const link = path.join(os.tmpdir(), `gnosis-pr-worktree-link-${process.pid}-${Date.now()}`);
  let linked = true;
  try {
    fs.symlinkSync(outside, link, 'dir');
  } catch {
    linked = false;
  }
  const { root, service, localWork } = setup(linked ? { worktreeFolder: link } : {});
  try {
    const opened = await service.open({ pr: PR });
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened));
    const listed = git(root, '-C', path.join(root, 'app'), 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => path.resolve(line.slice('worktree '.length)));
    assert.ok(listed.includes(opened.path), `${opened.path} is how Git lists it: ${listed.join(', ')}`);
    assert.ok(localWork.snapshot().repos[0]?.worktrees.some((worktree) => worktree.path === opened.path), 'Local work lists the same path');
    // Every later request about it, in either spelling, finds it.
    assert.equal((await service.removalCheck('acme/app', opened.path)).path, opened.path);
    assert.equal((await service.sync('acme/app', opened.path, PR, 'poll')).state, 'up-to-date');
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
    if (linked) fs.rmSync(link, { force: true });
  }
});

void test('a branch being rebased in a worktree is never deleted, though HEAD there is detached', async () => {
  const { root, clone, service, localWork } = setup();
  try {
    const opened = await service.open({ pr: PR });
    if (opened.status !== 'opened') throw new Error(JSON.stringify(opened));
    // Main moves on with a change that conflicts with the branch's.
    write(clone, 'login.ts', 'main version\n');
    git(clone, 'add', 'login.ts');
    git(clone, 'commit', '-q', '-m', 'main login');
    // The rebase stops on the conflict: HEAD is detached, and rebase-merge/head-name names the branch.
    try {
      git(opened.path, 'rebase', 'main');
    } catch {
      /* The conflict stops it, as expected. */
    }
    assert.equal(git(opened.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'detached mid-rebase');
    const kept = await service.deleteBranch('acme/app', 'feature/login');
    assert.equal(kept.status, 'kept');
    assert.match(kept.message, /rebased/);
    assert.notEqual(git(clone, 'branch', '--list', 'feature/login'), '');
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('a second Open in worktree while one runs is refused, and the first goes on', async () => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const runner: LocalGitRunner = async (cwd, args, options) => {
    if (args.includes('fetch')) await held;
    return runLocalGit(cwd, args, options);
  };
  const { root, service, localWork } = setup({}, runner);
  try {
    const first = service.open({ pr: PR }, (phase) => {
      if (phase === 'fetching') void second();
    });
    let refused: unknown;
    const second = async () => {
      refused = await service.open({ pr: PR });
      release();
    };
    const result = await first;
    assert.equal(result.status, 'opened');
    assert.deepEqual(refused, { status: 'failed', message: 'Another Open in worktree is running. Wait for it, or cancel it.' });
  } finally {
    localWork.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('one canonical folder: short names, symlinks and (on Windows) case compare equal', () => {
  const real = tmp('canon');
  try {
    assert.equal(canonicalFolder(path.join(real, '.', 'x', '..')), real);
    assert.equal(canonicalFolder(path.join(real, 'missing')), path.join(real, 'missing'), 'a missing folder keeps its resolved form');
    assert.equal(folderKey('C:\\Users\\Me', 'win32'), 'c:\\users\\me');
    assert.equal(folderKey('/Users/Me', 'darwin'), '/Users/Me');
    // A Windows short name or a symlink reaches the same folder: realpath.native spells it one way.
    assert.equal(canonicalFolder('C:\\Users\\RUNNER~1\\x', (value) => value.replace('RUNNER~1', 'runneradmin')), path.resolve('C:\\Users\\runneradmin\\x'));
    assert.equal(sameFolder(real, path.join(real, '.')), true);
  } finally {
    fs.rmSync(real, { recursive: true, force: true });
  }
});
