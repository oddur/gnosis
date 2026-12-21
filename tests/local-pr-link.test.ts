import test from 'node:test';
import assert from 'node:assert/strict';
import {
  linkPrWorktrees,
  linkedPrForWorktree,
  prLocalBadge,
  sharedViewedKeys,
  shownScope,
} from '../lib/local-pr-link';
import { restoreWorkspaceTabs } from '../lib/workspace-tabs';
import { changeContentKey, type PrChangeFile, type PrChanges } from '../lib/pr-changes';
import type { LocalWorkSnapshot, LocalWorktree } from '../lib/local-work';
import type { ReviewMember } from '../lib/workbench';

const sha = (c: string) => c.repeat(40);
const clean = { changed: 0, untracked: 0, conflicted: 0 };
const worktree = (over: Partial<LocalWorktree>): LocalWorktree => ({
  path: '/src/engine-wt/fix',
  branch: 'fix',
  head: sha('a'),
  main: false,
  detached: false,
  ...over,
});
const pr = (over: Partial<ReviewMember> = {}) =>
  ({
    url: 'https://github.com/klang/engine/pull/7',
    number: 7,
    repo: 'klang/engine',
    headRepo: 'klang/engine',
    headBranch: 'fix',
    baseBranch: 'main',
    baseSha: sha('0'),
    headSha: sha('a'),
    state: 'open',
    merged: false,
    updatedAt: '2026-11-01T00:00:00Z',
    ...over,
  }) as ReviewMember;
const snapshot = (worktrees: LocalWorktree[], repo = 'klang/engine'): LocalWorkSnapshot => ({
  refreshing: false,
  repos: [{ repo, clonePath: '/src/engine', remote: 'origin', worktrees }],
});

void test('the badge names only work GitHub does not have', () => {
  const upstream = { ...clean, oid: sha('b'), branch: 'fix', upstream: 'origin/fix' };
  assert.equal(prLocalBadge(worktree({ status: { ...upstream, ahead: 3, behind: 0, changed: 1, untracked: 1 } }), pr()), '3 unpushed · 2 uncommitted');
  // Pushed and clean: the PR has everything, so no badge, even though HEAD is ahead of the default branch.
  assert.equal(prLocalBadge(worktree({ status: { ...upstream, ahead: 0, behind: 2 }, base: { ref: 'origin/main', ahead: 5, behind: 0 } }), pr()), '');
  assert.equal(prLocalBadge(worktree({ status: { ...upstream, ahead: 0, behind: 0, changed: 2, conflicted: 1 } }), pr()), '2 uncommitted · 1 conflicted');
  // No upstream: the base count would count the PR's own commits, so HEAD against the PR head decides.
  const noUpstream = { ...clean, oid: sha('a'), branch: 'fix' };
  const base = { ref: 'origin/main', ahead: 4, behind: 0 };
  assert.equal(prLocalBadge(worktree({ status: noUpstream, base }), pr()), '');
  assert.equal(prLocalBadge(worktree({ status: { ...noUpstream, oid: sha('c') }, base }), pr()), 'not at PR head');
  // Tracking origin/main while pushing to origin/fix: the upstream's ahead count is not what the PR lacks.
  const tracksMain = { ...clean, oid: sha('c'), branch: 'fix', upstream: 'origin/main', ahead: 4, behind: 0 };
  assert.equal(prLocalBadge(worktree({ status: tracksMain }), pr(), 'origin'), 'not at PR head');
  assert.equal(prLocalBadge(worktree({ status: { ...tracksMain, oid: sha('a') } }), pr(), 'origin'), '', 'at the PR head');
  assert.equal(prLocalBadge(worktree({ status: { ...tracksMain, upstream: 'origin/fix' } }), pr(), 'origin'), '4 unpushed');
});

void test('a PR links to the worktree its head branch is checked out in', () => {
  const dirty = worktree({ status: { ...clean, oid: sha('a'), branch: 'fix', upstream: 'origin/fix', ahead: 1, behind: 0 } });
  const links = linkPrWorktrees(snapshot([worktree({ path: '/src/engine', branch: 'main', main: true }), dirty]), [pr(), pr({ url: 'https://github.com/klang/engine/pull/8', number: 8, headBranch: 'other' })]);
  assert.deepEqual([...links.keys()], ['https://github.com/klang/engine/pull/7']);
  assert.equal(links.get(pr().url)?.path, '/src/engine-wt/fix');
  assert.equal(links.get(pr().url)?.badge, '1 unpushed');
  assert.equal(linkedPrForWorktree(links, 'Klang/Engine', '/src/engine-wt/fix'), pr().url);
  assert.equal(linkedPrForWorktree(links, 'klang/engine', '/src/engine'), undefined);
  // Closed or merged PRs, detached, prunable or unreadable worktrees, and another repository's clone link nothing.
  assert.equal(linkPrWorktrees(snapshot([dirty]), [pr({ state: 'closed' })]).size, 0);
  assert.equal(linkPrWorktrees(snapshot([dirty]), [pr({ merged: true })]).size, 0);
  assert.equal(linkPrWorktrees(snapshot([{ ...dirty, detached: true, branch: undefined, status: { ...clean } }]), [pr()]).size, 0);
  assert.equal(linkPrWorktrees(snapshot([{ ...dirty, prunable: '' }]), [pr()]).size, 0);
  assert.equal(linkPrWorktrees(snapshot([{ ...dirty, error: 'gone' }]), [pr()]).size, 0);
  assert.equal(linkPrWorktrees(snapshot([dirty], 'klang/tools'), [pr()]).size, 0);
  // A PR from another fork with the same branch name is not this clone's.
  assert.equal(linkPrWorktrees(snapshot([dirty]), [pr({ headRepo: 'stranger/engine' })]).size, 0);
  assert.equal(linkPrWorktrees(undefined, [pr()]).size, 0);
});

void test('two clones on one PR branch: the one with local work wins', () => {
  const quiet = worktree({ path: '/a/fix', status: { ...clean, oid: sha('a'), branch: 'fix', upstream: 'origin/fix', ahead: 0, behind: 0 } });
  const busy = worktree({ path: '/b/fix', status: { ...clean, oid: sha('a'), branch: 'fix', upstream: 'origin/fix', ahead: 0, behind: 0, changed: 1 } });
  const two: LocalWorkSnapshot = {
    refreshing: false,
    repos: [
      { repo: 'klang/engine', clonePath: '/a', remote: 'origin', worktrees: [quiet] },
      { repo: 'klang/engine', clonePath: '/b', remote: 'origin', worktrees: [busy] },
    ],
  };
  assert.equal(linkPrWorktrees(two, [pr()]).get(pr().url)?.path, '/b/fix');
});

void test('a scope belongs to the subject it was chosen on', () => {
  const state = { subjectId: 'pr-7', scope: 'uncommitted' as const };
  assert.equal(shownScope(state, 'pr-7', true), 'uncommitted');
  assert.equal(shownScope(state, 'pr-8', true), 'pr');
  assert.equal(shownScope(state, 'pr-7', false), 'pr', 'a PR whose worktree is gone shows the PR');
  assert.equal(shownScope(undefined, 'pr-7', true), 'pr');
});

void test('a saved tab keeps its local scope, and drops a bad one', () => {
  const saved = (localScope: unknown) => ({
    version: 1,
    active: 'a',
    tabs: [
      {
        id: 'a', title: 'PR', label: '#7', detail: 'klang/engine', section: 'changes',
        home: { account: 'maya', filters: {}, savedView: false, savedQuery: '', viewId: null, muted: false, tab: 'changes', selected: null, scroll: 0, subjectId: 'pr-7', localScope },
      },
    ],
  });
  const scope = (value: unknown) => {
    const tab = restoreWorkspaceTabs(saved(value), 'maya')?.tabs[0];
    return tab?.initial?.kind === 'restore' ? tab.initial.saved.home?.localScope : 'missing';
  };
  assert.equal(scope('uncommitted'), 'uncommitted');
  assert.equal(scope('branch'), 'branch');
  assert.equal(scope('pr'), undefined);
  assert.equal(scope('../etc'), undefined);
});

void test('a local file shares Viewed with the PR only when it reads exactly as the PR shows it', () => {
  const file = (path: string, over: Partial<PrChangeFile> = {}): PrChangeFile => ({ path, status: 'modified', additions: 1, deletions: 1, changeId: `id-${path}`, blobSha: sha('b'), ...over });
  const prChanges = {
    version: 1,
    url: pr().url,
    comparisonBase: sha('0'),
    fetchedAt: 0,
    metadata: {} as PrChanges['metadata'],
    files: [file('same.ts'), file('edited.ts'), file('status.ts'), file('short.ts', { blobSha: 'bbbbbbb' }), file('gone.ts', { status: 'deleted', blobSha: undefined })],
  } satisfies PrChanges;
  const local = {
    ...prChanges,
    url: 'local:/src/engine-wt/fix#worktree',
    local: { from: sha('0') },
    files: [
      file('same.ts', { changeId: 'local-same' }),
      file('edited.ts', { blobSha: sha('c') }),
      file('status.ts', { status: 'added' }),
      file('short.ts', { blobSha: 'bbbbbbb' }),
      file('gone.ts', { status: 'deleted', blobSha: undefined }),
      file('new.ts'),
    ],
  };
  assert.deepEqual([...sharedViewedKeys(local, prChanges)], [['same.ts', changeContentKey(pr().url, 'same.ts', 'id-same.ts')]]);
  // Another base commit (the base branch moved, or Uncommitted's HEAD) shares nothing.
  assert.equal(sharedViewedKeys({ ...local, local: { from: sha('9') } }, prChanges).size, 0);
  assert.equal(sharedViewedKeys(local, undefined).size, 0);
  assert.equal(sharedViewedKeys(local, { ...prChanges, comparison: {} as unknown as PrChanges['comparison'] }).size, 0);
});

void test('a shared file carries only the mark of the content it has now', async () => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) },
  });
  const { registerChangeProgress, registerSharedChangeProgress, markFileViewed, isFileViewed } = await import('../lib/file-view-progress');
  const { fileRevisionKey } = await import('../lib/pr-changes');
  const url = 'local:/src/engine-wt/carry#worktree';
  // The worktree's revision key is stable across edits; its change id follows the content.
  const local = (path: string, changeId: string) =>
    ({ version: 1, url, comparisonBase: sha('0'), fetchedAt: 0, metadata: { baseSha: sha('0'), headSha: 'h' } as PrChanges['metadata'], files: [{ path, status: 'modified', additions: 1, deletions: 1, changeId }] }) satisfies PrChanges;
  const prKey = (path: string) => changeContentKey(pr().url, path, `pr-${path}`);
  const revision = (path: string) => fileRevisionKey(url, path, sha('0'), 'h');
  const prRevision = (path: string) => fileRevisionKey(pr().url, path, 'b', 'p');
  // The PR's own revision of each file, so its Viewed state can be read.
  registerChangeProgress({ version: 1, url: pr().url, comparisonBase: sha('0'), fetchedAt: 0, metadata: { baseSha: 'b', headSha: 'p' } as PrChanges['metadata'], files: ['stale.ts', 'same.ts'].map((path) => ({ path, status: 'modified' as const, additions: 1, deletions: 1, changeId: `pr-${path}` })) });

  // Viewed at v1, then edited until it matches the PR head: the PR's file stays unviewed.
  registerChangeProgress(local('stale.ts', 'v1'));
  void markFileViewed(revision('stale.ts'), true);
  registerSharedChangeProgress(local('stale.ts', 'v2'), new Map([['stale.ts', prKey('stale.ts')]]));
  assert.equal(isFileViewed(prRevision('stale.ts')), false);
  assert.equal(isFileViewed(revision('stale.ts')), false);

  // Viewed as it is, and the PR catches up to the same content: the mark carries.
  registerChangeProgress(local('same.ts', 'v1'));
  void markFileViewed(revision('same.ts'), true);
  registerSharedChangeProgress(local('same.ts', 'v1'), new Map([['same.ts', prKey('same.ts')]]));
  assert.equal(isFileViewed(prRevision('same.ts')), true);
});

void test('only the PR revision now open shares Viewed: an older cached head does not', async () => {
  const { currentChanges } = await import('../lib/moved-symbols-plan');
  const cached = (headSha: string, baseSha = 'b') =>
    ({ version: 1, url: pr().url, comparisonBase: sha('0'), fetchedAt: 0, metadata: { headSha, baseSha } as PrChanges['metadata'], files: [] }) satisfies PrChanges;
  const open = { url: pr().url, headSha: 'p2', baseSha: 'b' };
  assert.equal(currentChanges(open, () => cached('p1')), undefined, 'the latest cached entry may be an older head');
  assert.equal(currentChanges(open, () => cached('p2', 'other')), undefined);
  assert.equal(currentChanges(open, () => cached('p2'))?.metadata.headSha, 'p2');
});
