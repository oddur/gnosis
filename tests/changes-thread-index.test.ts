import test from 'node:test';
import assert from 'node:assert/strict';
import { draftRows, threadRows } from '../components/changes-thread-index';
import type { PrChanges } from '../lib/pr-changes';
import type { GitHubReviewThread } from '../lib/review-threads';

const file = { path: 'queue.ts', previousPath: 'jobs.ts', changeId: 'v1', additions: 2, deletions: 1, status: 'renamed' as const };
function snapshot(number: number): PrChanges {
  const url = `https://github.com/o/r/pull/${number}`;
  return {
    version: 1, url, files: [file], fetchedAt: 0, comparisonBase: 'base',
    metadata: { url, headSha: `head${number}`, baseSha: 'base', baseBranch: 'main' } as PrChanges['metadata'],
  };
}
const comment = { id: 'one', body: '**Keep** the slot. <!-- private -->', url: '', createdAt: '', author: null };
const thread: GitHubReviewThread = {
  id: 't1', path: file.path, line: 12, startLine: 10, diffSide: 'RIGHT', isResolved: false,
  isOutdated: false, viewerCanResolve: true, viewerCanUnresolve: false, comments: [comment],
};
const pr = snapshot(1);
const entry = { snapshot: pr, key: file.path, file };

void test('the index follows renames, respects hidden comments and never links to stale lines', () => {
  const threads: GitHubReviewThread[] = [
    thread,
    { ...thread, id: 'left', diffSide: 'LEFT', path: 'jobs.ts', startDiffSide: 'RIGHT', isResolved: true },
    { ...thread, id: 'old', isOutdated: true, comments: [{ ...comment, isMinimized: true }] },
    { ...thread, id: 'other', path: 'different.ts' },
  ];
  const rows = (headSha = 'head1', baseSha = 'base') =>
    threadRows([entry], { [pr.url]: { data: { headSha, baseSha, threads } } });
  const result = rows();
  assert.deepEqual(result.map(r => [r.thread?.id, r.line, r.start]), [
    ['t1', 12, 10], ['left', 12, undefined], ['old', undefined, undefined],
  ]);
  assert.equal(result[0].preview, 'Keep the slot.');
  assert.doesNotMatch(result[2].preview, /slot/);
  assert.deepEqual(rows('head1', 'changed').map(r => r.line), [12, undefined, undefined]);
  assert.ok(rows('changed').every(r => r.line === undefined && r.start === undefined));
});

void test('a combined index retains the source PR and only links new lines at the stack tip', () => {
  const tip = snapshot(2);
  tip.stackComparison = {
    key: 'stack', subjectId: 's', members: [pr, tip].map(({ metadata, comparisonBase }) => ({ metadata, comparisonBase })),
    fileSources: { [file.path]: [pr.url, tip.url] },
  };
  const rows = threadRows([{ ...entry, snapshot: tip }], {
    [pr.url]: { data: { headSha: 'head1', baseSha: 'base', threads: [thread] } },
    [tip.url]: { data: { headSha: 'head2', baseSha: 'base', threads: [{ ...thread, id: 't2' }] } },
  });
  assert.deepEqual(rows.map(r => [r.url, r.line]), [[pr.url, undefined], [tip.url, 12]]);
  assert.deepEqual(draftRows([{ ...entry, snapshot: tip }], () => assert.fail('No combined drafts')), []);
});

void test('only draft comments for the current file, base and head appear in All', () => {
  const draft = {
    id: 'd', filePath: file.path, body: 'Pending', line: 2, side: 'RIGHT' as const, hunkHeader: '',
    codeSnippet: '', slideIndex: 0, headSha: 'head1', baseSha: 'base', baseBranch: 'main',
  };
  const rows = draftRows([entry], () => [
    draft, { ...draft, baseSha: 'previous' }, { ...draft, headSha: 'previous' },
    { ...draft, baseBranch: 'release' }, { ...draft, filePath: 'gone.ts' },
  ]);
  assert.deepEqual(rows.map(r => r.draft), [draft]);
});
