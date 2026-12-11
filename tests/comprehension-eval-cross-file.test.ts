import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildIndexedHunks } from '../lib/diff-parse';
import {
  CASE_SETS,
  caseDiff,
  CROSS_FILE_UPDATE_CASES,
  loadComprehensionCases,
  loadCrossFileCases,
  QUESTION_KINDS,
} from '../scripts/comprehension-eval/cases';
import { caseCost, parseComprehensionArgs } from '../scripts/comprehension-eval/cli';
import {
  armSummary,
  CROSS_FILE_CALL_GROWTH,
  crossFileBar,
  crossFileRunCost,
  formatCrossFileCost,
  formatCrossFileReport,
  newMisleads,
  type CrossFileRun,
} from '../scripts/comprehension-eval/cross-file';
import { JUDGE_PROMPT, judgeContent, keyFactsFound, scoreAnswers, wrongFactsFound } from '../scripts/comprehension-eval/judge';
import type { GradedRun } from '../scripts/comprehension-eval/metrics';
import { caseRepoFiles, outsideDiffProblems } from '../scripts/comprehension-eval/repo';
import { materializeResearchCase } from '../scripts/research-eval-lib';

// The cross-file comparison (`npm run eval:comprehension -- --cross-file`) is checked here without a model call.

const own = loadComprehensionCases(CASE_SETS['cross-file']);
const all = loadCrossFileCases();

void test('the cross-file set: new cases with clear cross-file effects, plus the update set’s two large cases', () => {
  assert.ok(own.length >= 3 && own.length <= 4, `${own.length} cases`);
  assert.deepEqual(
    all.map((item) => item.id),
    [...own.map((item) => item.id), ...CROSS_FILE_UPDATE_CASES]
  );
  for (const item of all) {
    const crossFile = item.questions.filter((question) => question.crossFile);
    assert.ok(crossFile.length >= 2, `${item.id}: ${crossFile.length} cross-file questions`);
    assert.ok(crossFile.length < item.questions.length, `${item.id}: other questions too, for "no new misleads elsewhere"`);
    assert.ok(buildIndexedHunks(caseDiff(item), {}, {}).length, item.id);
    for (const kind of QUESTION_KINDS) assert.ok(item.questions.some((question) => question.kind === kind), `${item.id}: a ${kind} question`);
  }
  for (const item of own) {
    assert.equal(path.dirname(item.diffPath), path.join(CASE_SETS['cross-file'], 'diffs'), item.id);
    // Each cross-file question hinges on a fact outside the diff, and names the plausible wrong answer.
    for (const question of item.questions.filter((entry) => entry.crossFile)) {
      assert.ok(question.needsContext, `${item.id}/${question.id}: needs context`);
      assert.ok(question.wrongFacts?.length, `${item.id}/${question.id}: wrong facts`);
    }
  }
});

void test('each new case’s outside-diff facts are in its repository and not in what the reader sees', () => {
  for (const item of own) assert.deepEqual(outsideDiffProblems(item), [], item.id);
});

void test('each expected answer names its key facts and trips none of its wrong facts', () => {
  for (const item of own)
    for (const question of item.questions) {
      assert.ok(keyFactsFound(question.expected, question.keyFacts).every(Boolean), `${item.id}/${question.id}`);
      assert.deepEqual(wrongFactsFound(question.expected, question.wrongFacts), [], `${item.id}/${question.id}`);
    }
});

void test('each case’s repository builds from its diff, with the callers, implementers, readers and tests outside it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-file-repos-'));
  const outside: Record<string, string[]> = {
    'parse-amount-cents': ['src/checkout/cart.ts', 'src/refunds/refund.ts', 'src/reports/csv.ts', 'tests/money/parse.test.ts'],
    'cache-store-ttl': ['src/cache/redis-store.ts', 'src/cache/memory-store.ts', 'tests/cache/session-cache.test.ts'],
    'retry-policy-settings': ['app/webhooks/dispatcher.py', 'scripts/reprocess.py'],
    'discount-cap-rounding': ['checkout/order.go', 'promos/staff.go', 'pricing/discount_test.go'],
  };
  try {
    for (const item of all) {
      const repo = caseRepoFiles(item);
      for (const file of outside[item.id] ?? []) assert.ok(file in repo.base && !(file in repo.head), `${item.id}: ${file} is outside the diff`);
      const made = await materializeResearchCase({ id: item.id, title: item.title, ...repo }, root);
      const show = (file: string) =>
        execFileSync('git', ['show', `${made.headSha}:${file}`], { cwd: path.join(root, `${item.id}.git`), encoding: 'utf8' });
      for (const [file, text] of Object.entries(repo.head)) assert.equal(show(file), text, `${item.id} head ${file}`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('order-pricing-review’s "what-changed" accepts the PR’s other parts, and the judge is given that', () => {
  const item = all.find((entry) => entry.id === 'order-pricing-review');
  const question = item?.questions.find((entry) => entry.id === 'what-changed');
  assert.ok(question?.acceptable?.length, 'an accepted answer');
  const accepted = question.acceptable.join(' ');
  for (const part of ['Inventory.reserve', '409', 'quiet hours', 'decideRefund', 'shippingCents']) assert.ok(accepted.includes(part), part);
  // The judge's message carries it beside the expected answer, and its prompt says how to use it.
  const content = JSON.parse(judgeContent([question], [{ id: question.id, answer: 'x', passages: [] }])) as {
    questions: { accepted: string[] }[];
  };
  assert.deepEqual(content.questions[0].accepted, question.acceptable);
  assert.match(JUDGE_PROMPT, /accepted/);
  // Narrow: the case's other questions accept nothing new.
  assert.ok(item?.questions.filter((entry) => entry.acceptable?.length).every((entry) => entry.id === 'what-changed'));
});

void test('a cross-file flag reaches the scored answer, for the report’s split', () => {
  const item = own[0];
  const question = item.questions.find((entry) => entry.crossFile);
  assert.ok(question);
  const [scored] = scoreAnswers([question], [{ id: question.id, answer: 'x', passages: [] }], undefined);
  assert.equal(scored.crossFile, true);
});

void test('--cross-file runs on the cross-file set with research in both arms, and alone', () => {
  const options = parseComprehensionArgs(['--cross-file', '--dry-run']);
  assert.equal(options.crossFile, true);
  assert.equal(options.set, 'cross-file');
  assert.equal(options.research, true);
  assert.equal(options.dryRun, true);
  assert.equal(parseComprehensionArgs([]).crossFile, false);
  assert.throws(() => parseComprehensionArgs(['--set', 'cross-file']), /runs with --cross-file/);
  assert.throws(() => parseComprehensionArgs(['--cross-file', '--set', 'default']), /cross-file set/);
  assert.throws(() => parseComprehensionArgs(['--cross-file', '--brief']), /alone/);
});

void test('the estimate is two research arms per case, and says the impact map makes no model call', () => {
  const cost = crossFileRunCost([2, 6], 1);
  assert.equal(cost.typical, 2 * (caseCost(2, true).typical + caseCost(6, true).typical));
  const text = formatCrossFileCost(cost, 2, 1, 'claude', 'm');
  assert.match(text, /twice \(cross-file research off, then on\)/);
  assert.match(text, new RegExp(`About ${cost.typical} model calls`));
  assert.match(text, /impact map makes no model call/);
});

// ── The report and the bar ──────────────────────────────────────────────────

const graded = (caseId: string, verdicts: Record<string, ['correct' | 'wrong' | 'partial' | 'not-stated', boolean]>): GradedRun => ({
  caseId,
  run: 1,
  answers: Object.entries(verdicts).map(([id, [verdict, crossFile]]) => ({
    id,
    kind: 'risk',
    ...(crossFile ? { crossFile: true } : {}),
    answer: '',
    passages: [],
    verdict,
    keyFacts: [],
    wrongFacts: [],
  })),
  rendered: { markdown: '', marked: '', words: 0, passages: [] },
});
const call = (stage: string) => ({ stage, inputChars: 4000, outputChars: 0, ms: 0 });
const calls = (...stages: string[]) => stages.map(call);

void test('the bar: fewer cross-file misleads, no new mislead elsewhere, accuracy not lower, calls up at most 20%', () => {
  const run: CrossFileRun = {
    caseId: 'c',
    run: 1,
    baseline: graded('c', { x1: ['wrong', true], x2: ['wrong', true], o1: ['correct', false], o2: ['not-stated', false] }),
    crossFile: graded('c', { x1: ['correct', true], x2: ['not-stated', true], o1: ['correct', false], o2: ['partial', false] }),
    calls: {
      baseline: calls('planner', 'research', 'writers', 'writers', 'text-edit', 'overview', 'reader', 'judge'),
      crossFile: calls('planner', 'research', 'writers', 'writers', 'text-edit', 'overview', 'reader', 'judge'),
    },
    research: { baseline: { calls: 1, lookups: 6 }, crossFile: { calls: 1, lookups: 8 } },
  };
  const bar = crossFileBar([run]);
  assert.deepEqual(bar, { crossFileMisleads: 'pass', otherMisleads: 'pass', accuracy: 'pass', calls: 'pass', callGrowth: 0, overall: 'pass' });
  const summary = armSummary([run], 'crossFile');
  assert.equal(summary.crossFile.wrong, 0);
  assert.equal(summary.crossFile.notStated, 1);
  assert.equal(summary.research.lookups, 8);
  assert.equal(summary.cost.explanationCalls, 6, 'the reader and the judge are the eval’s, not the explanation’s');
  const report = formatCrossFileReport([run]);
  assert.match(report, /Cross-file questions:\n {2}Baseline \(cross-file off\)\s+accuracy {3}0% · misled 100% \(2\) · not stated {3}0% \(0\) · n=2/);
  assert.match(report, /Cross-file research on\s+research 1 calls, 8 lookups · 6 explanation calls \(8 with reader and judge\)/);
  assert.match(report, /Bar overall: pass/);

  // A new mislead on another question, lower accuracy, and too many calls each fail it.
  const worse: CrossFileRun = {
    ...run,
    crossFile: graded('c', { x1: ['correct', true], x2: ['wrong', true], o1: ['wrong', false], o2: ['not-stated', false] }),
    calls: { ...run.calls, crossFile: [...run.calls.crossFile, call('research'), call('research')] },
  };
  const failing = crossFileBar([worse]);
  assert.equal(failing.otherMisleads, 'FAIL');
  assert.equal(failing.calls, 'FAIL');
  assert.ok(failing.callGrowth > CROSS_FILE_CALL_GROWTH);
  assert.equal(failing.overall, 'FAIL');
  assert.deepEqual(newMisleads([worse]), [{ caseId: 'c', run: 1, question: 'o1', crossFile: false, baseline: 'correct' }]);
  assert.match(formatCrossFileReport([worse]), /New misleads with cross-file research on[\s\S]*c#1 o1: baseline correct/);
  // No misleads to remove in either arm: unproven, not a pass.
  const none: CrossFileRun = {
    ...run,
    baseline: graded('c', { x1: ['correct', true], o1: ['correct', false] }),
    crossFile: graded('c', { x1: ['correct', true], o1: ['correct', false] }),
  };
  assert.equal(crossFileBar([none]).crossFileMisleads, 'inconclusive');
  assert.equal(crossFileBar([none]).overall, 'inconclusive');
  // A run with an arm missing fails the bar and is named.
  const failed: CrossFileRun = { caseId: 'd', run: 1, calls: { baseline: [], crossFile: [] }, research: {} };
  assert.equal(crossFileBar([run, failed]).overall, 'FAIL');
  assert.match(formatCrossFileReport([run, failed]), /Failed runs, left out of the numbers above: d/);
});

void test('over two runs, the report shows each run per arm and pools each case across runs', () => {
  const runOf = (run: number, crossFileVerdict: 'correct' | 'wrong'): CrossFileRun => ({
    caseId: 'c',
    run,
    baseline: { ...graded('c', { x1: ['wrong', true], o1: ['correct', false] }), run },
    crossFile: { ...graded('c', { x1: [crossFileVerdict, true], o1: ['correct', false] }), run },
    calls: { baseline: calls('planner', 'writers'), crossFile: calls('planner', 'writers') },
    research: {},
  });
  const report = formatCrossFileReport([runOf(1, 'correct'), runOf(2, 'wrong')]);
  assert.match(report, /Per run/);
  assert.match(report, /run 1 Cross-file research on\s+100% · 0 · 100%/);
  assert.match(report, /run 2 Cross-file research on\s+0% · 1 · {2}50%/);
  // One line per case, pooled over its runs: 2 baseline misleads, 1 with cross-file research, 4 calls per arm.
  assert.match(report, /Per case, over 2 runs[^\n]*\n {2}c\s+misled 2 → 1 · accuracy 0% → 50% · calls 4 → 4/);
  assert.match(report, /Cross-file misleads: 2 → 1/);
});
