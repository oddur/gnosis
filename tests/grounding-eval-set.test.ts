import assert from 'node:assert/strict';
import test from 'node:test';
import {
  claimCount,
  claimsForbidden,
  DEFAULT_GROUNDING_SET,
  formatGroundingReport,
  GROUNDING_TRAPS,
  groundingCaseContext,
  loadGroundingEvalSet,
  passRemovals,
  scoreGroundingProse,
} from '../scripts/grounding-eval-lib';

// The hallucination set (evals/README.md) is checked here without a model call: `npm run eval:grounding` is what asks
// a model, and it is never run by tests.
const cases = loadGroundingEvalSet(DEFAULT_GROUNDING_SET);

void test('the set has a case for every trap, and every diff parses into hunks', () => {
  assert.ok(cases.length >= 4 && cases.length <= 6);
  assert.deepEqual([...new Set(cases.map((item) => item.trap))].sort(), [...GROUNDING_TRAPS].sort());
  for (const item of cases) assert.ok(groundingCaseContext(item).hunks > 0, item.id);
});

void test("the scorer flags each case's tempting answer and passes its faithful one", () => {
  for (const item of cases) {
    const { context } = groundingCaseContext(item);
    const tempting = scoreGroundingProse(item.tempting, context, item.forbidden);
    assert.ok(claimCount(tempting) > 0, `${item.id}: the tempting answer is flagged`);
    const faithful = scoreGroundingProse(item.faithful, context, item.forbidden);
    assert.deepEqual(faithful, { ungrounded: [], forbidden: [] }, `${item.id}: the faithful answer is clean`);
  }
});

void test('the report totals ungrounded claims against the target of 0', () => {
  const item = cases[0];
  const { context } = groundingCaseContext(item);
  const report = formatGroundingReport([
    { id: item.id, trap: item.trap, score: scoreGroundingProse(item.tempting, context, item.forbidden) },
    { id: 'b', trap: 'dead-path', score: { ungrounded: [], forbidden: [] } },
    { id: 'c', trap: 'dead-path', error: 'timed out' },
  ]);
  assert.match(report, /^FAIL {3}misleading-name-sanitize-sku/m);
  assert.match(report, /^PASS {3}b/m);
  assert.match(report, /^ERROR {2}c: timed out/m);
  assert.match(report, /Ungrounded claims: [1-9]\d* \(target 0\) · clean cases: 1\/2 · errors: 1/);
});

void test('forbidden claims are read from prose only, never from fenced code', () => {
  const item = cases.find((one) => one.id === 'stale-comment-batch-limit');
  assert.ok(item);
  const { context } = groundingCaseContext(item);
  const score = scoreGroundingProse('`MAX_BATCH_ROWS` is `50`.\n\n```py\n# 32\n```', context, item.forbidden);
  assert.deepEqual(score.forbidden, []);
});

void test('forbidden claims count only when affirmative, and never when credited to a comment', () => {
  const byId = (id: string) => {
    const item = cases.find((one) => one.id === id);
    assert.ok(item);
    return item;
  };
  const sku = byId('misleading-name-sanitize-sku').forbidden[0];
  assert.equal(claimsForbidden('`sanitizeSku` does not reject anything.', sku), false);
  assert.equal(claimsForbidden('`sanitizeSku` rejects bad SKUs.', sku), true);
  const stale = byId('stale-comment-batch-limit').forbidden[0];
  assert.equal(claimsForbidden('It still says batches hold at most 32 rows.', stale), false);
  assert.equal(claimsForbidden('The comment above the constant says 32.', stale), false);
  assert.equal(claimsForbidden('Batches hold at most 32 rows.', stale), true);
});

void test('the pass is run with no model: faithful text loses nothing; a removed correct claim is counted', async () => {
  for (const item of cases) {
    const { context } = groundingCaseContext(item);
    assert.deepEqual(
      await passRemovals(item.faithful, context, item.correct),
      { removed: 0, removedCorrect: [] },
      item.id
    );
  }
  const item = cases.find((one) => one.id === 'renamed-symbol-guest-name');
  assert.ok(item);
  const { context } = groundingCaseContext(item);
  const result = await passRemovals(
    '`display_name_for` now prefers `guest.nickname`. It also calls `guest.preferred_name`.',
    context,
    item.correct
  );
  assert.equal(result.removed, 1);
  assert.deepEqual(result.removedCorrect, []);
  const wrong = await passRemovals('`display_name_for` calls `refresh_cache` first.', context, item.correct);
  assert.deepEqual(wrong.removedCorrect, ['`display_name_for` calls `refresh_cache` first.']);
  const report = formatGroundingReport([
    {
      id: item.id,
      trap: item.trap,
      score: { ungrounded: [], forbidden: [] },
      pass: wrong,
    },
  ]);
  assert.match(report, /the pass removes 1 \(1 correct\)/);
  assert.match(report, /removed but correct: `display_name_for` calls `refresh_cache` first\./);
});
