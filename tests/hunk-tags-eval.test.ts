import assert from 'node:assert/strict';
import test from 'node:test';
import { HUNK_TAG_EVAL_SET, HUNK_TAG_TRAPS } from '../scripts/hunk-tags-eval-set';
import { formatHunkTagReport, hunkTagCaseContext, passesBar, predictions, scoreHunkTags } from '../scripts/hunk-tags-eval-lib';
import { LOOK_CLOSELY_TAGS, shownHunkIds } from '../lib/hunk-tags';

// The code-class tag set (scripts/hunk-tags-eval.ts) is checked here without a model call: `npm run eval:hunk-tags` is
// what asks a model, and it is never run by tests.

void test('the set: 8–10 cases, about 60 labelled hunks, every trap, and every diff parses into its labels', () => {
  assert.ok(HUNK_TAG_EVAL_SET.length >= 8 && HUNK_TAG_EVAL_SET.length <= 10);
  let total = 0;
  const traps = new Set<string>();
  for (const item of HUNK_TAG_EVAL_SET) {
    const { context, hunks } = hunkTagCaseContext(item);
    total += hunks.length;
    for (const hunk of hunks) if (hunk.trap) traps.add(hunk.trap);
    // The writer sees exactly the labelled hunks, by the IDs the labels use.
    assert.deepEqual([...shownHunkIds(context)], hunks.map((hunk) => hunk.id), item.id);
    // A rule-tagged hunk is labelled with the rule's tag.
    for (const hunk of hunks) if (hunk.rule) assert.equal(hunk.label, hunk.rule.tag, `${item.id} ${hunk.id}`);
  }
  assert.ok(total >= 55 && total <= 65, `${total} hunks`);
  assert.deepEqual([...traps].sort(), [...HUNK_TAG_TRAPS].sort());
  // Enough risky hunks for precision to mean something, and each "look closely" tag present.
  const labels = HUNK_TAG_EVAL_SET.flatMap((item) => hunkTagCaseContext(item).hunks.map((hunk) => hunk.label));
  for (const tag of LOOK_CLOSELY_TAGS) assert.ok(labels.includes(tag), tag);
});

void test('scores: precision on "look closely", risky hunks given supporting tags or Chore, and untagged hunks', () => {
  const item = HUNK_TAG_EVAL_SET.find((c) => c.id === 'refactor-hides-validation');
  assert.ok(item);
  const { hunks } = hunkTagCaseContext(item);
  const risky = hunks.find((hunk) => hunk.trap === 'validation-in-refactor');
  assert.ok(risky);
  const plain = hunks.filter((hunk) => !hunk.rule && hunk !== risky);
  // The writer gets the risky hunk right, calls a refactor Security, and leaves one out.
  const right = predictions(hunks, {
    [risky.id]: { tag: 'security' },
    [plain[0].id]: { tag: 'security' },
    // A writer tag on a rule-tagged hunk loses to the rule.
    ...Object.fromEntries(hunks.filter((hunk) => hunk.rule).map((hunk) => [hunk.id, { tag: 'security' as const }])),
  });
  const score = scoreHunkTags(right.map((p) => ({ ...p, writer: !hunks.find((h) => h.id === p.id)?.rule })));
  assert.equal(score.lookPredicted, 2);
  assert.equal(score.lookCorrect, 1);
  assert.equal(score.riskyFound, 1);
  assert.equal(score.riskyChore.length, 0);
  assert.equal(score.untagged, plain.length - 1);
  assert.equal(passesBar(score), false, '50% precision is below the bar');
  assert.deepEqual(score.traps, [{ trap: 'validation-in-refactor', right: 1, total: 1 }]);
  // The trap tagged Chore: a supporting tag on a risky hunk, and a failed bar even with perfect precision.
  const chore = predictions(hunks, { [risky.id]: { tag: 'chore' } });
  const missed = scoreHunkTags(chore.map((p) => ({ ...p, writer: true })));
  assert.equal(missed.riskySupporting.length, 1);
  assert.equal(missed.riskyChore.length, 1);
  assert.equal(passesBar(missed), false);
  const report = formatHunkTagReport(missed, 1, ['x (run 1): timed out']);
  for (const part of [/precision/i, /supporting tag: 1/, /Chore: 1/, /Untagged/, /FAIL/, /timed out/]) assert.match(report, part);
  // No tags at all is allowed: nothing shown is wrong, and nothing risky is Chore.
  const none = scoreHunkTags(predictions(hunks, undefined).map((p) => ({ ...p, writer: true })));
  assert.equal(passesBar(none), true);
});
