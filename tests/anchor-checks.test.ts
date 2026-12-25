import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkReviewCheckAnchors, checkTermCode, symbolNoteCodeProblem, type AnchorDrop } from '../lib/anchor-checks';
import {
  addGroundingStats,
  emptyGroundingStats,
  groundingActivityNote,
  withAnchorDrops,
} from '../lib/explanation-grounding-pass';
import { readVerification, verificationNote } from '../lib/explanation-verification';
import { parseSymbolNotes, type SymbolCandidate } from '../lib/symbol-notes';

// One hunk of src/queue.ts: new lines 10-13 (11 and 12 added), old lines 10-11 (11 removed).
const hunks = [
  {
    filePath: 'src/queue.ts',
    hunkHeader: '@@ -10,2 +10,4 @@',
    content: [
      ' const retryBudget = 3;',
      '-let pending = 0;',
      '+let pending = new Map();',
      '+const limit = 30_000;',
      ' export {};',
    ].join('\n'),
  },
];

void test('a review check anchored to a file outside the section loses its anchor and is counted', () => {
  const { checks, dropped } = checkReviewCheckAnchors(
    [{ text: 'Check the limit', filePath: 'src/other.ts', startLine: 11 }],
    hunks
  );
  assert.equal(checks.length, 1);
  assert.equal(checks[0].text, 'Check the limit');
  assert.equal(checks[0].filePath, undefined);
  assert.equal(checks[0].startLine, undefined);
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].kind, 'review-check');
});

void test('a review check anchored to a line outside every hunk loses its anchor', () => {
  for (const startLine of [9, 14, 400, 0, -1, 1.5]) {
    const { checks, dropped } = checkReviewCheckAnchors(
      [{ text: 'Check it', filePath: 'src/queue.ts', startLine }],
      hunks
    );
    assert.equal(checks[0].startLine, undefined, `line ${startLine}`);
    assert.equal(checks[0].filePath, undefined, `line ${startLine}`);
    assert.equal(dropped.length, 1, `line ${startLine}`);
  }
});

void test('a review check on a line of its hunks keeps its anchor, and a cross-cutting check is not counted', () => {
  const input = [
    { text: 'Added line', filePath: 'src/queue.ts', startLine: 12 },
    { text: 'Context line', filePath: 'src/queue.ts', startLine: 10 },
    { text: 'Across files' },
  ];
  const { checks, dropped } = checkReviewCheckAnchors(input, hunks);
  assert.deepEqual(checks, input);
  assert.equal(dropped.length, 0);
});

void test('a check list with mixed anchors counts each dropped one', () => {
  const { checks, dropped } = checkReviewCheckAnchors(
    [
      { text: 'a', filePath: 'src/queue.ts', startLine: 11 },
      { text: 'b', filePath: 'src/nope.ts', startLine: 11 },
      { text: 'c', filePath: 'src/queue.ts', startLine: 99 },
    ],
    hunks
  );
  assert.deepEqual(
    checks.map((check) => check.startLine ?? null),
    [11, null, null]
  );
  assert.equal(dropped.length, 2);
});

void test('a term quoting code with one character changed is dropped; one quoting the code exactly is kept', () => {
  const sources = { diff: hunks };
  const exact = { 'retry-budget': { name: 'Retry budget', text: 'How many retries a worker gets: `retryBudget`.' } };
  assert.deepEqual(checkTermCode(exact, sources), { terms: exact, dropped: [] });

  const typo = { 'retry-budget': { name: 'Retry budget', text: 'How many retries a worker gets: `retryBudgat`.' } };
  const result = checkTermCode({ ...typo, 'pending-map': { name: 'Pending map', text: 'Now a `Map`.' } }, sources);
  assert.deepEqual(Object.keys(result.terms ?? {}), ['pending-map']);
  assert.equal(result.dropped.length, 1);
  assert.equal(result.dropped[0].kind, 'term');

  // A term with plain words only is a concept: not checked against the code.
  const plain = { backoff: { name: 'Backoff', text: 'Waiting longer between retries.' } };
  assert.deepEqual(checkTermCode(plain, sources).terms, plain);
  // Every term dropped leaves none.
  assert.equal(checkTermCode(typo, sources).terms, undefined);
});

const candidate: SymbolCandidate = {
  key: 'k1',
  filePath: 'src/queue.ts',
  kind: 'function',
  name: 'enqueue',
  change: 'modified',
  side: 'after',
  start: 1,
  end: 4,
  before: 'function enqueue(item) {\n  pending += 1;\n}',
  after: 'function enqueue(item) {\n  pending.set(item.id, item);\n}',
  changedLines: 1,
};

void test('a symbol note quoting code its symbol lacks is dropped and reported; an exact one is kept', () => {
  assert.equal(symbolNoteCodeProblem({ does: 'Adds `item` to `pending`.' }, candidate), undefined);
  assert.ok(symbolNoteCodeProblem({ does: 'Adds `item` to `pendinq`.' }, candidate));
  assert.equal(symbolNoteCodeProblem({ does: 'Queues an item.' }, candidate), undefined);

  const dropped: AnchorDrop[] = [];
  const ok = parseSymbolNotes(
    { notes: [{ id: 's1', skip: false, does: 'Queues an item.', changed: 'Keys `pending` by `item.id` now.' }] },
    [candidate],
    dropped
  );
  assert.equal(ok.length, 1);
  assert.equal(dropped.length, 0);

  const bad = parseSymbolNotes(
    { notes: [{ id: 's1', skip: false, does: 'Queues an item.', changed: 'Keys `pending` by `item.uid` now.' }] },
    [candidate],
    dropped
  );
  assert.deepEqual(bad, []);
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].kind, 'symbol-note');
});

void test('dropped items are counted in the grounding stats, Activity and the saved verification note', () => {
  const base = { ...emptyGroundingStats(), checked: 2, grounded: 2 };
  assert.equal(withAnchorDrops(base, 0), base);
  const dropped = withAnchorDrops(base, 3);
  assert.equal(dropped.dropped, 3);
  assert.equal(addGroundingStats(dropped, withAnchorDrops(base, 2)).dropped, 5);
  assert.equal(addGroundingStats(base, base).dropped, undefined);

  const quiet = groundingActivityNote(base) ?? '';
  const noted = groundingActivityNote(dropped) ?? '';
  assert.notEqual(noted, quiet);
  assert.match(noted, /\b3\b/);

  const saved = readVerification({ head: 'abcdef1', context: {}, grounding: dropped });
  assert.ok(saved);
  assert.equal(saved.grounding.dropped, 3);
  const before = readVerification({ head: 'abcdef1', context: {}, grounding: base });
  assert.ok(before);
  assert.equal(before.grounding.dropped, undefined);
  assert.notEqual(verificationNote(saved), verificationNote(before));
  assert.match(verificationNote(saved), /\b3\b/);
});
