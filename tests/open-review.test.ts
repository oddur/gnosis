import assert from 'node:assert/strict';
import test from 'node:test';
import { filterPickerPRs, pickerPRs, pullRequestLink, repositoryChoices } from '../lib/open-review';
import { member, mine } from './notification-fixtures';

void test('paste opens the canonical GitHub PR even outside the current role and repo filters', () => {
  const pr = member(123);
  const link = ' https://github.com/O/R/pull/123/files?diff=split#diff-a ';
  assert.deepEqual(pullRequestLink(link), { repo: 'O/R', number: 123, url: 'https://github.com/O/R/pull/123' });
  assert.equal(filterPickerPRs(pickerPRs([pr], []), link, 'By me', 'other/repo')[0]?.member, pr);
  for (const invalid of [
    'https://github.com/o/r/issues/1',
    'https://example.org/o/r/pull/1',
    'https://github.com/o/r/pull/1oops',
    'not a URL',
  ]) {
    assert.equal(pullRequestLink(invalid), undefined);
  }
});

void test('PR search keeps stack members distinct, deduplicates personal results and combines filters', () => {
  const request = member(10, { role: 'review-requested' });
  const prs = pickerPRs(
    [request, mine(20), request],
    [
      { ...request, repoOwner: 'o', repoName: 'r' },
      { ...member(30), url: 'https://github.com/o/s/pull/30', repoOwner: 'o', repoName: 's', role: 'assigned' },
    ]
  );
  assert.equal(prs.length, 3);
  assert.equal(prs[0].member, request);
  assert.deepEqual(
    filterPickerPRs(prs, '@Alice', 'Requested', '').map((row) => row.number),
    [10, 30]
  );
  assert.equal(filterPickerPRs(prs, '#2', 'By me', 'o/r')[0].number, 20);
  assert.equal(filterPickerPRs(prs, 'FEATURE-10', 'All', 'o/s').length, 0);
  assert.equal(filterPickerPRs(prs, 'FEATURE-10', 'All', 'o/r').length, 1);
});

void test('repository counts include each PR once and retain selections outside the queue', () => {
  const queue = pickerPRs([member(1), member(1), member(2, { repo: 'O/R' })], []);
  const selected = ['o/r', 'old/project'];
  assert.deepEqual(
    repositoryChoices(queue, selected, '').map((r) => [r.key, r.count, r.selected]),
    [
      ['o/r', 2, true],
      ['old/project', 0, true],
    ]
  );
  assert.deepEqual(repositoryChoices(queue, selected, 'NEW/Repo'), [
    { key: 'new/repo', name: 'NEW/Repo', selected: false, count: 0 },
  ]);
  assert.equal(repositoryChoices(queue, selected, 'new/').length, 0);
});

void test('local preview counts renamed files once and keeps literal tabs and newlines in filenames', async () => {
  const { parseNumstat } = await import('../lib/local-clone');
  const files = parseNumstat('1\t2\t\0old.ts\0new.ts\0' + '3\t4\tsrc/a\tb\n.ts\0');
  assert.deepEqual(
    [...files],
    [
      ['new.ts', { additions: 1, deletions: 2 }],
      ['src/a\tb\n.ts', { additions: 3, deletions: 4 }],
    ]
  );
});
