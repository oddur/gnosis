import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canRead, groupSavedReviews, matchingSaved, savedLibrary } from '../lib/saved-library';
import type { ReviewHistoryEntry } from '../lib/types';

const old: ReviewHistoryEntry = {
  id: 'old', prTitle: 'Original request', prUrl: 'https://github.com/sample/engine/pull/42',
  author: 'Mira', savedAt: '2026-03-01T10:00:00Z', prHeadSha: 'abc123', riskLevel: 'low',
};
const latest: ReviewHistoryEntry = {
  ...old, id: 'new', prTitle: 'Bound retries', savedAt: '2026-03-05T11:00:00Z',
  prHeadSha: '789def', reuse: { from: old.id, written: 2, kept: 3 },
};
const local = { ...old, id: 'local', prUrl: 'local:/dev/git/desktop#main..HEAD', prTitle: 'Local changes' };

void test('the newest version represents the PR while search can return a renamed or older version', () => {
  const groups = groupSavedReviews([old, local, latest]);
  const { rows, counts, repositories } = savedLibrary(groups, [], new Set([old.prUrl]), () => old.id);
  assert.deepEqual(counts, { All: 2, Updated: 1, Starred: 1, Local: 1 });
  assert.deepEqual(repositories, ['desktop', 'sample/engine']);
  assert.deepEqual(rows.get(latest.id)?.versions, [latest, old]);
  assert.deepEqual(rows.get(latest.id)?.updated, { written: 2 });
  assert.equal(matchingSaved(rows, 'All', 'all', 'Original').get(latest.id), old);
  assert.equal(matchingSaved(rows, 'Starred', 'all', 'ABC123').get(latest.id), old);
  assert.equal(matchingSaved(rows, 'Updated', 'sample/engine', 'MIRA').get(latest.id), latest);
  assert.equal(matchingSaved(rows, 'Local', 'sample/engine', '').size, 0);
  assert.equal(matchingSaved(rows, 'Local', 'desktop', '').get(local.id), local);
  assert.equal(savedLibrary(groups, [], new Set(), () => latest.id).counts.Updated, 0);
});

void test('a failed or generating version leaves earlier explanations accessible, and legacy reviews can open', () => {
  assert.ok(canRead(old));
  for (const status of ['failed', 'generating'] as const) {
    const groups = groupSavedReviews([{ ...latest, status }, old]);
    const { rows, counts } = savedLibrary(groups, [], new Set(), () => old.id);
    assert.equal(counts.Updated, 0);
    assert.equal(canRead(groups[0][0]), false);
    assert.equal(rows.get(latest.id)?.versions[1], old);
  }
});

void test('local comparisons keep separate ranges and repositories', () => {
  const other = { ...local, id: 'second', prUrl: 'local:/dev/git/desktop#feature..HEAD' };
  const branch = { ...local, id: 'third', prUrl: 'local:/dev/git/engine#main..HEAD' };
  assert.equal(groupSavedReviews([local, other, branch]).length, 3);
});
