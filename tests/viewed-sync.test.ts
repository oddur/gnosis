import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIEWED_WRITE_BATCH,
  isViewedAccessError,
  nextBackoffMs,
  parseViewedPage,
  readIntervalMs,
  step,
  validViewedReport,
  viewedMutation,
  writeBatches,
  type AgreedViewed,
  type GitHubViewedState,
  type ViewedAction,
} from '../lib/viewed-sync';

const K = 'key-now';
const OLD = 'key-before';
type Agreed = 'none' | 'viewed' | 'unviewed' | 'viewed-old' | 'unviewed-old';
const agreedOf = (value: Agreed): AgreedViewed | undefined =>
  value === 'none'
    ? undefined
    : { viewed: value.startsWith('viewed'), key: value.endsWith('-old') ? OLD : K };

/**
 * Every combination of (local, GitHub, agreed): [local, github, agreed, action, agreement saved now]. `-old` is an
 * agreement made at another change of the file (`changeContentKey`), as before a push that changed it.
 */
const table: [boolean, GitHubViewedState | undefined, Agreed, ViewedAction, boolean | undefined][] = [
  // GitHub unknown: nothing, whatever else.
  ...(['none', 'viewed', 'unviewed', 'viewed-old', 'unviewed-old'] as Agreed[]).flatMap(
    (agreed) =>
      [
        [true, undefined, agreed, 'none', undefined],
        [false, undefined, agreed, 'none', undefined],
      ] as [boolean, undefined, Agreed, ViewedAction, undefined][]
  ),
  // Both Viewed: agreed.
  [true, 'VIEWED', 'none', 'none', true],
  [true, 'VIEWED', 'viewed', 'none', true],
  [true, 'VIEWED', 'unviewed', 'none', true],
  [true, 'VIEWED', 'viewed-old', 'none', true],
  [true, 'VIEWED', 'unviewed-old', 'none', true],
  // Gnosis Viewed, GitHub UNVIEWED: GitHub was unmarked after an agreed Viewed of this change; otherwise Gnosis wins.
  [true, 'UNVIEWED', 'none', 'mark', undefined],
  [true, 'UNVIEWED', 'viewed', 'pull-unmark', undefined],
  [true, 'UNVIEWED', 'unviewed', 'mark', undefined],
  [true, 'UNVIEWED', 'viewed-old', 'mark', undefined],
  [true, 'UNVIEWED', 'unviewed-old', 'mark', undefined],
  // Gnosis Viewed, GitHub DISMISSED: Gnosis's mark is for this very change (a rebase that left it alone): marked again.
  [true, 'DISMISSED', 'none', 'mark', undefined],
  [true, 'DISMISSED', 'viewed', 'mark', undefined],
  [true, 'DISMISSED', 'unviewed', 'mark', undefined],
  [true, 'DISMISSED', 'viewed-old', 'mark', undefined],
  [true, 'DISMISSED', 'unviewed-old', 'mark', undefined],
  // Gnosis not Viewed, GitHub VIEWED: Gnosis was unmarked after an agreed Viewed of this change; otherwise GitHub wins.
  // Never an unmark without an agreement about this change.
  [false, 'VIEWED', 'none', 'pull-mark', undefined],
  [false, 'VIEWED', 'viewed', 'unmark', undefined],
  [false, 'VIEWED', 'unviewed', 'pull-mark', undefined],
  [false, 'VIEWED', 'viewed-old', 'pull-mark', undefined],
  [false, 'VIEWED', 'unviewed-old', 'pull-mark', undefined],
  // Neither Viewed: agreed, DISMISSED included (a changed file Gnosis shows unviewed too).
  ...(['none', 'viewed', 'unviewed', 'viewed-old', 'unviewed-old'] as Agreed[]).flatMap(
    (agreed) =>
      [
        [false, 'UNVIEWED', agreed, 'none', false],
        [false, 'DISMISSED', agreed, 'none', false],
      ] as [boolean, GitHubViewedState, Agreed, ViewedAction, boolean][]
  ),
];

void test('step decides every combination of local, GitHub and agreed', () => {
  assert.equal(table.length, 2 * 4 * 5, 'every combination is listed once');
  const seen = new Set(table.map(([local, github, agreed]) => `${local}:${github}:${agreed}`));
  assert.equal(seen.size, table.length);
  for (const [local, github, agreed, action, saved] of table) {
    const result = step({ local, github, agreed: agreedOf(agreed), key: K });
    const label = `local ${local}, GitHub ${github}, agreed ${agreed}`;
    assert.equal(result.action, action, label);
    assert.deepEqual(result.agreed, saved === undefined ? undefined : { viewed: saved, key: K }, label);
  }
});

void test('DISMISSED: a rebase that kept the change marks it again; a new change Gnosis has not viewed stays unviewed', () => {
  // Viewed at K, GitHub dismissed it after a force push, and the PR's change for the file is still K.
  assert.equal(step({ local: true, github: 'DISMISSED', agreed: { viewed: true, key: K }, key: K }).action, 'mark');
  // The push changed the file: Gnosis shows the new change unviewed, so nothing is written either way.
  const changed = step({ local: false, github: 'DISMISSED', agreed: { viewed: true, key: OLD }, key: K });
  assert.equal(changed.action, 'none');
  assert.deepEqual(changed.agreed, { viewed: false, key: K });
});

void test('writes go out in batches of at most 40 aliases, paths as variables', () => {
  const writes = Array.from({ length: 95 }, (_, i) => ({ path: `src/${i}.ts`, viewed: i % 2 === 0 }));
  const batches = writeBatches(writes);
  assert.deepEqual(batches.map((batch) => batch.length), [40, 40, 15]);
  assert.deepEqual(batches.flat(), writes);
  const { query, variables } = viewedMutation(batches[2]);
  assert.equal((query.match(/\bw\d+: /g) ?? []).length, 15);
  assert.match(query, /w0: markFileAsViewed\(input: \{ pullRequestId: \$pr, path: \$p0 \}\)/);
  assert.match(query, /w1: unmarkFileAsViewed\(input: \{ pullRequestId: \$pr, path: \$p1 \}\)/);
  assert.equal(variables.p0, 'src/80.ts');
  assert.ok(!query.includes('src/'), 'no path in the query text');
  assert.throws(() => viewedMutation(writes.slice(0, VIEWED_WRITE_BATCH + 1)));
});

void test('reads wait 10 s per 100 files; back-off doubles from 1 to 5 minutes', () => {
  assert.equal(readIntervalMs(0), 10_000);
  assert.equal(readIntervalMs(100), 10_000);
  assert.equal(readIntervalMs(101), 20_000);
  assert.equal(readIntervalMs(3000), 300_000);
  const steps: number[] = [];
  let value: number | undefined;
  for (let i = 0; i < 5; i++) steps.push((value = nextBackoffMs(value)));
  assert.deepEqual(steps, [60_000, 120_000, 240_000, 300_000, 300_000]);
});

void test('a read page keeps known states and the next cursor', () => {
  const page = parseViewedPage({
    repository: {
      pullRequest: {
        id: 'PR_1',
        headRefOid: 'a'.repeat(40),
        files: {
          nodes: [
            { path: 'a.ts', viewerViewedState: 'VIEWED' },
            { path: 'b.ts', viewerViewedState: 'DISMISSED' },
            { path: 'c.ts', viewerViewedState: 'SOMETHING_NEW' },
            null,
          ],
          pageInfo: { hasNextPage: true, endCursor: 'abc' },
        },
      },
    },
  });
  assert.deepEqual(page, {
    id: 'PR_1',
    headSha: 'a'.repeat(40),
    files: [
      { path: 'a.ts', state: 'VIEWED' },
      { path: 'b.ts', state: 'DISMISSED' },
    ],
    next: 'abc',
  });
  assert.equal(parseViewedPage({ repository: { pullRequest: null } }), undefined);
});

void test('access refusals are told apart from rate limits and other errors', () => {
  assert.ok(isViewedAccessError({ errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] }));
  assert.ok(isViewedAccessError({ errors: [{ type: 'INSUFFICIENT_SCOPES' }] }));
  assert.ok(isViewedAccessError(new Error('Resource not accessible by personal access token')));
  assert.ok(isViewedAccessError({ status: 403, message: 'Forbidden' }));
  assert.ok(!isViewedAccessError({ status: 403, message: 'API rate limit exceeded' }));
  assert.ok(!isViewedAccessError({ status: 403, message: 'Forbidden', response: { headers: { 'x-ratelimit-remaining': '0' } } }));
  assert.ok(!isViewedAccessError({ status: 502, message: 'Bad gateway' }));
  assert.ok(!isViewedAccessError(new Error('fetch failed')));
});

void test('a report from the renderer is checked', () => {
  const head = 'b'.repeat(40);
  const valid = validViewedReport({
    url: 'https://github.com/o/r/pull/7',
    baseSha: 'a'.repeat(40),
    headSha: head,
    view: true,
    files: [{ path: 'a.ts', key: 'k', viewed: true }, { path: '', key: 'k', viewed: true }, { path: 'b.ts', key: 'k', viewed: 'yes' }],
  });
  assert.deepEqual(valid?.files, [{ path: 'a.ts', key: 'k', viewed: true }]);
  assert.equal(validViewedReport({ url: 'local:/x#worktree', baseSha: '', headSha: head, files: [] }), undefined);
  assert.equal(validViewedReport({ url: 'https://github.com/o/r/pull/7', baseSha: '', headSha: 'short', files: [] }), undefined);
});
