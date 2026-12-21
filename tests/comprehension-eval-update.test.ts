import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CASE_SETS, caseDiff, casePreviousDiff, loadComprehensionCases } from '../scripts/comprehension-eval/cases';
import { parseComprehensionArgs } from '../scripts/comprehension-eval/cli';
import { armCost, callSaving, completedRuns, formatUpdateReport, updateCaseCost, updateRegressions, type UpdateRun } from '../scripts/comprehension-eval/update';
import type { GradedRun } from '../scripts/comprehension-eval/metrics';
import { buildIndexedHunks } from '../lib/diff-parse';
import { hunkBodyKey, matchPushSections } from '../lib/explanation-reuse';
import { resolveDiffHunks } from '../lib/hunk-ownership';
import type { Slide } from '../lib/types';

const cases = loadComprehensionCases(CASE_SETS.update);
const files = (diff: string) => new Set(buildIndexedHunks(diff, {}, {}).map((hunk) => hunk.filePath)).size;

void test('the update set: two-push cases, with the pushes the design names', () => {
  assert.ok(cases.length >= 6 && cases.length <= 10, String(cases.length));
  const pushes = cases.map((item) => item.push);
  for (const push of ['line-shift', 'cross-file-callee', 'rename']) assert.ok(pushes.includes(push), push);
  for (const item of cases) {
    assert.ok(item.previousDiffPath, item.id);
    assert.ok(buildIndexedHunks(casePreviousDiff(item), {}, {}).length, item.id);
  }
});

/** The first push explained one section per file, as a stand-in for a planner: what the matcher keeps is fixed. */
function firstExplanation(diff: string): Slide[] {
  const hunks = buildIndexedHunks(diff, {}, {});
  const map = new Map(hunks.map((hunk) => [hunk.id, hunk]));
  const paths = [...new Set(hunks.map((hunk) => hunk.filePath))];
  return paths.map((filePath, index) => ({
    id: `slide-${index + 1}`,
    slideNumber: index + 1,
    title: filePath,
    slideType: 'feature',
    narrative: `Changes ${filePath}.`,
    reviewFocus: null,
    diffHunks: resolveDiffHunks(hunks.filter((hunk) => hunk.filePath === filePath).map((hunk) => hunk.id), map),
    contextSnippets: [],
    affectedFiles: [filePath],
    dependsOn: [],
  }));
}

void test('each case’s second push keeps some sections of the first and changes others, as its push says', () => {
  for (const item of cases) {
    const slides = firstExplanation(casePreviousDiff(item));
    const second = buildIndexedHunks(caseDiff(item), {}, {});
    const { kept } = matchPushSections(
      slides,
      second.map((hunk) => ({ id: hunk.id, filePath: hunk.filePath, hunkHeader: hunk.expandedHunkHeader, content: hunk.expandedContent }))
    );
    assert.ok(kept.length >= 1, `${item.id}: something is kept`);
    assert.ok(kept.length < slides.length || second.length > slides.flatMap((s) => s.diffHunks).length, `${item.id}: something changed`);
    if (item.push === 'line-shift') {
      const moved = kept.flatMap((section) => section.slide.diffHunks.filter((hunk, at) => hunk.hunkHeader !== section.previous.diffHunks[at].hunkHeader));
      assert.ok(moved.length, `${item.id}: a kept hunk took new line numbers`);
    }
    if (item.push === 'context-change') {
      const before = new Set(slides.flatMap((slide) => slide.diffHunks.map(hunkBodyKey)));
      assert.ok(second.some((hunk) => !before.has(hunkBodyKey({ filePath: hunk.filePath, hunkHeader: hunk.expandedHunkHeader, content: hunk.expandedContent }))), item.id);
    }
  }
});

void test('--update runs on the update set, alone', () => {
  const options = parseComprehensionArgs(['--update', '--dry-run']);
  assert.equal(options.update, true);
  assert.equal(options.set, 'update');
  assert.equal(parseComprehensionArgs([]).update, false);
  assert.deepEqual(parseComprehensionArgs(['--update', '--only', 'a,b']).cases, ['a', 'b']);
  assert.throws(() => parseComprehensionArgs(['--only', 'a', '--cases', 'b']), /not both/);
  assert.throws(() => parseComprehensionArgs(['--update', '--set', 'context']), /update set/);
  assert.throws(() => parseComprehensionArgs(['--set', 'update']), /--update/);
  assert.throws(() => parseComprehensionArgs(['--update', '--research']), /alone/);
  assert.equal(parseComprehensionArgs(['--update']).diagrams, 'off');
  assert.equal(parseComprehensionArgs(['--update', '--diagrams', 'automatic']).diagrams, 'automatic');
  assert.throws(() => parseComprehensionArgs(['--diagrams', 'automatic']), /--update/);
  assert.throws(() => parseComprehensionArgs(['--update', '--diagrams', 'on']), /off or automatic/);
});

void test('the estimate: about 120–180 calls for the six small cases, more with the two large ones', () => {
  const cost = (list: typeof cases) => list.reduce((sum, item) => sum + updateCaseCost(files(casePreviousDiff(item)), files(caseDiff(item))).typical, 0);
  const small = cost(cases.filter((item) => item.scale !== 'large'));
  assert.ok(small >= 100 && small <= 180, String(small));
  assert.ok(cost(cases) > small);
});

void test('the large cases: 6 or more files, a review-comments push that keeps most of them, and one line shift', () => {
  const large = cases.filter((item) => item.scale === 'large');
  assert.equal(large.length, 2);
  for (const item of large) {
    const slides = firstExplanation(casePreviousDiff(item));
    assert.ok(slides.length >= 6, `${item.id}: ${slides.length} files`);
    const second = buildIndexedHunks(caseDiff(item), {}, {});
    const { kept } = matchPushSections(
      slides,
      second.map((hunk) => ({ id: hunk.id, filePath: hunk.filePath, hunkHeader: hunk.expandedHunkHeader, content: hunk.expandedContent }))
    );
    assert.ok(kept.length >= slides.length - 3 && kept.length < slides.length, `${item.id}: kept ${kept.length} of ${slides.length}`);
    assert.ok(kept.some((section) => section.slide.diffHunks.some((hunk, at) => hunk.hunkHeader !== section.previous.diffHunks[at].hunkHeader)), `${item.id}: a line shift`);
  }
});

const graded = (verdicts: Record<string, 'correct' | 'wrong' | 'partial'>): GradedRun => ({
  caseId: 'c',
  run: 1,
  answers: Object.entries(verdicts).map(([id, verdict]) => ({ id, kind: 'what', answer: '', passages: [], verdict, keyFacts: [], wrongFacts: [] })),
  rendered: { markdown: '', marked: '', words: 0, passages: [] },
});

void test('the bar: no mislead where the full rewrite was right, and 40% fewer explanation calls', () => {
  const call = (stage: string) => ({ stage, inputChars: 400, outputChars: 0, ms: 0 });
  const run: UpdateRun = {
    caseId: 'c',
    run: 1,
    full: graded({ a: 'correct', b: 'correct', c: 'wrong' }),
    reuse: graded({ a: 'wrong', b: 'partial', c: 'wrong' }),
    calls: {
      full: ['planner', 'writers', 'writers', 'text-edit', 'overview', 'reader', 'judge'].map(call),
      first: ['planner'].map(call),
      reuse: ['planner', 'overview', 'reader', 'judge'].map(call),
    },
  };
  assert.deepEqual(updateRegressions([run]), [{ caseId: 'c', run: 1, question: 'a' }]);
  const full = armCost(run.calls.full);
  const reuse = armCost(run.calls.reuse);
  assert.equal(full.explanationCalls, 5);
  assert.equal(reuse.explanationCalls, 2);
  assert.equal(callSaving(full, reuse), 0.6);
});

void test('a failed run is left out of the numbers and fails the bar, by name', () => {
  const call = (stage: string) => ({ stage, inputChars: 400, outputChars: 0, ms: 0 });
  const done: UpdateRun = {
    caseId: 'done',
    run: 1,
    full: graded({ a: 'correct' }),
    reuse: graded({ a: 'correct' }),
    calls: { full: ['planner', 'writers', 'writers', 'overview'].map(call), first: [], reuse: ['overview'].map(call) },
  };
  const failed: UpdateRun = { caseId: 'broke', run: 1, full: graded({ a: 'correct' }), calls: { full: ['planner'].map(call), first: [], reuse: ['planner'].map(call) } };
  assert.deepEqual(completedRuns([done, failed]).map((run) => run.caseId), ['done']);
  const report = formatUpdateReport([done, failed]);
  assert.ok(report.includes('broke'));
  assert.ok(!report.includes('pass'), report);
  assert.ok(formatUpdateReport([done]).includes('pass'));
});

void test('diagram calls count as explanation calls, and the bar is on the large cases when there are some', () => {
  const call = (stage: string) => ({ stage, inputChars: 400, outputChars: 0, ms: 0 });
  assert.deepEqual(
    (({ explanationCalls, diagramCalls }) => ({ explanationCalls, diagramCalls }))(armCost(['planner', 'diagram-intents', 'diagrams', 'diagrams', 'reader'].map(call))),
    { explanationCalls: 4, diagramCalls: 3 }
  );
  const run = (caseId: string, scale: 'large' | undefined, full: number, reuse: number): UpdateRun => ({
    caseId,
    run: 1,
    ...(scale ? { scale } : {}),
    full: graded({ a: 'correct' }),
    reuse: graded({ a: 'correct' }),
    calls: { full: Array.from({ length: full }, () => call('writers')), first: [], reuse: Array.from({ length: reuse }, () => call('writers')) },
  });
  // Small cases save little; the large one saves half: the bar passes on the large one.
  const report = formatUpdateReport([run('small', undefined, 10, 9), run('big', 'large', 20, 10)]);
  assert.ok(report.includes('pass') && !report.includes('FAIL'), report);
  assert.ok(formatUpdateReport([run('small', undefined, 10, 9), run('big', 'large', 20, 15)]).includes('FAIL'));
  assert.ok(updateCaseCost(14, 14, true).typical > updateCaseCost(14, 14).typical);
});
