import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrChanges } from '../lib/pr-changes';
import type { ViewedPull, ViewedReport } from '../lib/viewed-sync';

const URL = 'https://github.com/o/r/pull/7';
const BASE = 'b'.repeat(40);
const HEAD = 'a'.repeat(40);
const snapshot = (overrides: Partial<PrChanges> = {}, headSha = HEAD): PrChanges => ({
  version: 1,
  url: URL,
  comparisonBase: BASE,
  fetchedAt: 0,
  metadata: { baseSha: BASE, headSha } as PrChanges['metadata'],
  files: ['a.ts', 'b.ts'].map((path) => ({ path, status: 'modified' as const, additions: 1, deletions: 1, changeId: `id-${path}` })),
  ...overrides,
});

void test('the renderer reports a PR’s file marks at its head, applies pulls for the same change, and skips comparisons', async () => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) },
  });
  const { registerChangeProgress, registerSharedChangeProgress, markFileViewed, isFileViewed } = await import('../lib/file-view-progress');
  const { changeContentKey, fileRevisionKey } = await import('../lib/pr-changes');
  const { startViewedSync, pullMarks } = await import('../lib/viewed-sync-client');
  const reports: ViewedReport[] = [];
  let onPull: ((pull: ViewedPull) => void) | undefined;
  const stop = startViewedSync({ reportViewed: (value) => reports.push(value), onViewedPull: (callback) => ((onPull = callback), () => {}) });
  const revision = (path: string) => fileRevisionKey(URL, path, BASE, HEAD);

  registerChangeProgress(snapshot());
  assert.equal(reports.length, 1);
  assert.equal(reports[0].view, true);
  assert.deepEqual(reports[0].files, [
    { path: 'a.ts', key: changeContentKey(URL, 'a.ts', 'id-a.ts'), viewed: false },
    { path: 'b.ts', key: changeContentKey(URL, 'b.ts', 'id-b.ts'), viewed: false },
  ]);

  // A mark is reported once its run ends (a microtask later), as a change, not a view.
  void markFileViewed(revision('a.ts'), true);
  await Promise.resolve();
  assert.equal(reports.length, 2);
  assert.equal(reports[1].view, false);
  assert.deepEqual(reports[1].files.map((file) => file.viewed), [true, false]);

  // Main pulls GitHub's Viewed for b.ts at this change, and an unmark for a file whose change moved on.
  onPull?.({
    url: URL,
    headSha: HEAD,
    files: [
      { path: 'b.ts', key: changeContentKey(URL, 'b.ts', 'id-b.ts'), viewed: true },
      { path: 'a.ts', key: changeContentKey(URL, 'a.ts', 'older'), viewed: false },
    ],
  });
  assert.equal(isFileViewed(revision('b.ts')), true);
  assert.equal(isFileViewed(revision('a.ts')), true, 'a pull for another change is left alone');

  // A commit comparison, a stack comparison and a worktree's shared registration never report.
  const count = reports.length;
  registerChangeProgress(snapshot({ comparison: {} as PrChanges['comparison'] }));
  registerChangeProgress(snapshot({ stackComparison: {} as PrChanges['stackComparison'] }));
  registerSharedChangeProgress({ ...snapshot(), url: 'local:/src/r#worktree' }, new Map());
  assert.equal(reports.length, count);

  // A pull for another head than the one shown changes nothing.
  assert.deepEqual(pullMarks(snapshot(), { url: URL, headSha: 'c'.repeat(40), files: [{ path: 'a.ts', key: changeContentKey(URL, 'a.ts', 'id-a.ts'), viewed: false }] }), {
    mark: [],
    unmark: [],
  });
  stop();
});
