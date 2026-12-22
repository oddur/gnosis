import assert from 'node:assert/strict';
import { test } from 'node:test';
import { behindHead, explanationChanges, explanationHeads, sectionCodes } from '../lib/since-review-explanation';
import { overallLine } from '../components/SinceReviewCard';
import type { ReviewGuide, Slide } from '../lib/types';

const A = 'a'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);
const URL = 'https://github.com/o/r/pull/1';
const OTHER = 'https://github.com/o/r/pull/2';

const slide = (n: number, hunks: { filePath: string; hunkHeader: string; label?: string }[], stableId = `s${n}`): Slide =>
  ({ id: `slide-${n}`, slideNumber: n, stableId, title: `Section ${n}`, diffHunks: hunks.map((hunk) => ({ ...hunk, content: '', language: 'ts', renderedHtml: '' })) }) as unknown as Slide;

const PATCH = ['@@ -10,3 +10,3 @@ function flush() {', ' a();', '-limit(100);', '+limit(200);', ' b();', '@@ -70,2 +70,3 @@', ' x();', '+y();', ' z();'].join('\n');
const comparison = (url: string, headSha = C) => ({
  url,
  headSha,
  baseline: { kind: 'review' as const, sha: A, at: '2026-12-18T10:00:00Z' },
  files: [{ path: 'src/queue.ts', status: 'modified' as const, additions: 2, deletions: 1, patch: PATCH }],
});

void test('changed sections, facts and changes no section covers', () => {
  const review = {
    prUrl: URL,
    headSha: C,
    slides: [
      slide(1, [{ filePath: 'src/queue.ts', hunkHeader: '@@ -8,6 +8,6 @@', label: 'flush' }]),
      slide(2, [{ filePath: 'src/other.ts', hunkHeader: '@@ -1,3 +1,3 @@' }]),
    ],
  } as Pick<ReviewGuide, 'prUrl' | 'headSha' | 'slides' | 'snapshot'>;
  assert.deepEqual(sectionCodes(review)[0].hunks[0].range, [8, 13]);
  const changes = explanationChanges(review, [comparison(URL)]);
  assert.deepEqual(changes.sections.map((one) => [one.index, one.id, one.notInExplanation]), [[1, 's1', false]]);
  assert.deepEqual(changes.sections[0].changes.symbols, ['flush']);
  assert.deepEqual(changes.uncovered.map((file) => [file.path, file.added, file.removed]), [['src/queue.ts', 1, 0]]);
  assert.equal(changes.behind, false);
  // One section: its own facts say it all, so the card has no overall line.
  assert.equal(overallLine(changes), undefined);
});

void test('an explanation behind the head marks its sections not yet in the explanation', () => {
  const review = { prUrl: URL, headSha: D, slides: [slide(1, [{ filePath: 'src/queue.ts', hunkHeader: '@@ -8,6 +8,6 @@' }])] } as Pick<ReviewGuide, 'prUrl' | 'headSha' | 'slides' | 'snapshot'>;
  const changes = explanationChanges(review, [comparison(URL)]);
  assert.equal(changes.behind, true);
  assert.equal(changes.sections[0].notInExplanation, true);
  // Written at the baseline itself, the old side places the change.
  const atBaseline = explanationChanges({ ...review, headSha: A }, [comparison(URL)]);
  assert.equal(atBaseline.sections[0].notInExplanation, true);
  assert.deepEqual(atBaseline.sections.map((one) => one.index), [1]);
});

void test('a stack maps each member by its prefixed paths and its own head', () => {
  const member = (url: string, number: number, headSha: string) => ({ url, number, repo: 'o/r', headSha });
  const review = {
    prUrl: URL,
    headSha: C,
    snapshot: { subject: { members: [member(URL, 1, C), member(OTHER, 2, D)] } },
    slides: [
      slide(1, [{ filePath: 'PR-o~r-1/src/queue.ts', hunkHeader: '@@ -8,6 +8,6 @@' }]),
      slide(2, [{ filePath: 'PR-o~r-2/src/queue.ts', hunkHeader: '@@ -8,6 +8,6 @@' }]),
    ],
  } as unknown as Pick<ReviewGuide, 'prUrl' | 'headSha' | 'slides' | 'snapshot'>;
  assert.deepEqual([...explanationHeads(review)], [[URL, C], [OTHER, D]]);
  const changes = explanationChanges(review, [comparison(OTHER, D)]);
  assert.deepEqual(changes.sections.map((one) => [one.index, one.changes.url]), [[2, OTHER]]);
});

void test('the overall line counts a change two sections show once', () => {
  const review = {
    prUrl: URL,
    headSha: C,
    slides: [slide(1, [{ filePath: 'src/queue.ts', hunkHeader: '@@ -8,6 +8,6 @@' }]), slide(2, [{ filePath: 'src/queue.ts', hunkHeader: '@@ -9,4 +9,4 @@' }])],
  } as Pick<ReviewGuide, 'prUrl' | 'headSha' | 'slides' | 'snapshot'>;
  const changes = explanationChanges(review, [comparison(URL)]);
  assert.deepEqual(changes.sections.map((one) => [one.index, one.changes.added, one.changes.removed]), [[1, 1, 1], [2, 1, 1]], 'each section shows the change');
  // The first hunk once, the uncovered second once: +2 −1 over one file.
  assert.deepEqual(changes.totals, { files: 1, added: 2, removed: 1 });
  // Sections, files and lines only: reverted files and changes in no section have their own lists.
  const line = overallLine(changes) ?? '';
  for (const part of ['2 sections', '1 file', '+2', '−1']) assert.ok(line.includes(part), line);
  assert.ok(!/revert|section:/i.test(line), line);
});

void test('behind the head: one rule for the card and the page', () => {
  const single = { prUrl: URL, headSha: C } as Pick<ReviewGuide, 'prUrl' | 'headSha' | 'snapshot'>;
  assert.equal(behindHead(single, [{ url: URL, headSha: C }]), false);
  assert.equal(behindHead(single, [{ url: URL, headSha: D }]), true, 'a new head');
  // A stack's heads are its snapshot's: a member the explanation never saw is behind too.
  const member = (url: string, number: number, headSha: string) => ({ url, number, repo: 'o/r', headSha });
  const stack = { prUrl: URL, headSha: C, snapshot: { subject: { members: [member(URL, 1, C), member(OTHER, 2, D)] } } } as unknown as Pick<ReviewGuide, 'prUrl' | 'headSha' | 'snapshot'>;
  assert.equal(behindHead(stack, [{ url: URL, headSha: C }, { url: OTHER, headSha: D }]), false);
  assert.equal(behindHead(stack, [{ url: URL, headSha: C }, { url: OTHER, headSha: C }]), true);
  assert.equal(behindHead(stack, [{ url: 'https://github.com/o/r/pull/3', headSha: C }]), true);
  // The card's own "behind" is the same rule over the comparisons.
  const changes = explanationChanges({ ...single, slides: [] } as Pick<ReviewGuide, 'prUrl' | 'headSha' | 'slides' | 'snapshot'>, [comparison(URL, D)]);
  assert.equal(changes.behind, behindHead(single, [{ url: URL, headSha: D }]));
});
