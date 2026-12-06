import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyNarrativeCorrections,
  CHECK_HREF_PREFIX,
  crossCheckNarratives,
  narrativeClaims,
  NARRATIVE_REVIEW_PROMPT,
  parseNarrativeReview,
  reviewSectionNarrative,
  sectionSource,
  withoutCheckMarks,
} from '../lib/narrative-review';
import { normalizeExplanationPreferences } from '../lib/explanation-options';
import { plainTermText } from '../lib/explanation-terms';
import type { GenerateOptions } from '../lib/provider';
import type { DiffHunk } from '../lib/types';

const hunk: DiffHunk = {
  filePath: 'src/queue.ts',
  hunkHeader: '@@ -1,3 +1,4 @@',
  content: ' export function limit() {\n-  return 10;\n+  // Five slots per worker.\n+  return 5;\n }',
  language: 'typescript',
  renderedHtml: '',
};
const narrative = [
  'The queue now allows **ten** slots per worker.',
  '',
  '```excerpt',
  'src/queue.ts:3',
  '```',
  '',
  '## Callers',
  '- Callers wait for a free slot.',
  '- Workers release slots in order.',
].join('\n');
// Source line 6 is "+  return 5;" (1: path, 2: header, 3..7: content).
const answer = (corrections: unknown[]) => JSON.stringify({ corrections });

void test('claims are the lines a reader reads as claims: not fences, headings or blank lines', () => {
  assert.deepEqual(
    narrativeClaims(narrative).map((claim) => [claim.id, claim.line, claim.text]),
    [
      [0, 0, 'The queue now allows **ten** slots per worker.'],
      [1, 7, '- Callers wait for a free slot.'],
      [2, 8, '- Workers release slots in order.'],
    ]
  );
  const source = sectionSource([hunk]);
  assert.ok(source);
  assert.match(source.text, /\[S6\] \+ {2}return 5;/);
  assert.equal(sectionSource([]), undefined, 'nothing to check against');
});

void test('only concrete corrections with exact quotes and real source lines survive', () => {
  const claims = narrativeClaims(narrative);
  const lines = sectionSource([hunk])?.lines ?? [];
  const parsed = parseNarrativeReview(
    answer([
      { claim: 0, quote: '**ten**', replacement: '**five**', note: 'The limit is 5.', evidence: [6] },
      { claim: 0, quote: 'slots', replacement: 'x', note: 'A second correction to the same claim.', evidence: [6] },
      { claim: 1, quote: 'not in the claim', replacement: 'x', note: 'n', evidence: [6] },
      { claim: 2, quote: 'in order', replacement: null, note: 'The hunks do not show release order.', evidence: [99] },
      { claim: 2, quote: 'in order', replacement: 'x\ny', note: 'Multi-line.', evidence: [4] },
      { claim: 9, quote: 'x', replacement: 'y', note: 'Unknown claim.', evidence: [6] },
    ]),
    claims,
    lines
  );
  assert.deepEqual(parsed, [
    { claim: 0, quote: '**ten**', replacement: '**five**', note: 'The limit is 5.', evidence: [6] },
    { claim: 2, quote: 'in order', replacement: null, note: 'Multi-line.', evidence: [4] },
  ]);
  assert.throws(() => parseNarrativeReview('not json', claims, lines));
  assert.throws(() => parseNarrativeReview('{"edits":[]}', claims, lines));
});

void test('a correction applies in place; one it cannot apply marks its claim instead', () => {
  const claims = narrativeClaims(narrative);
  const applied = applyNarrativeCorrections(
    narrative,
    [
      { claim: 0, quote: '**ten**', replacement: '**five**', note: 'The limit is 5.', evidence: [6] },
      { claim: 2, quote: 'in order', replacement: null, note: 'Release order is not in this code.', evidence: [4] },
    ],
    claims
  );
  assert.equal(applied.corrected, 1);
  assert.deepEqual(applied.checks, [{ note: 'Release order is not in this code.' }]);
  assert.match(applied.narrative, /^The queue now allows \*\*five\*\* slots per worker\.$/m);
  assert.match(applied.narrative, new RegExp(`- Workers release slots in order\\. \\[Unconfirmed\\]\\(${CHECK_HREF_PREFIX}0\\)$`, 'm'));
  assert.match(applied.narrative, /```excerpt\nsrc\/queue\.ts:3\n```/, 'excerpts are untouched');
  assert.equal(withoutCheckMarks(applied.narrative).includes('Unconfirmed'), false);
  assert.equal(plainTermText(applied.narrative).includes('Unconfirmed'), false, 'chat and search never see the mark');
});

void test('one stubbed model call per section with code; nothing to fix changes nothing', async () => {
  const calls: GenerateOptions[] = [];
  const responses = [
    answer([{ claim: 0, quote: '**ten**', replacement: '**five**', note: 'The limit is 5.', evidence: [6] }]),
    answer([]),
  ];
  const generate = (options: GenerateOptions) => {
    calls.push(options);
    return Promise.resolve(responses.shift() ?? answer([]));
  };
  const slides = [
    { id: 'slide-1', narrative, diffHunks: [hunk] },
    { id: 'slide-2', narrative: 'No code here.', diffHunks: [] },
    { id: 'slide-3', narrative: 'Callers wait for a slot.', diffHunks: [hunk] },
    { id: 'slide-4', narrative: 'Still writing.', diffHunks: [hunk], draftStatus: 'writing' as const },
  ];
  const result = await crossCheckNarratives({ slides, model: 'claude-opus-5-5', generate, paused: () => false, pauseFrom: () => false });
  assert.equal(calls.length, 2, 'sections with code only, and never a draft');
  assert.equal(calls[0].systemPrompt, NARRATIVE_REVIEW_PROMPT);
  assert.equal(calls[0].isolated, true);
  assert.deepEqual((JSON.parse(calls[0].content) as { claims: unknown[] }).claims[0], { id: 0, text: 'The queue now allows **ten** slots per worker.' });
  assert.deepEqual([...result.changed.keys()], ['slide-1']);
  assert.equal(result.corrected, 1);
  assert.equal(await reviewSectionNarrative({ slide: { narrative: '', diffHunks: [hunk] }, model: 'claude-opus-5-5', generate }), undefined);
});

void test('the check respects usage limits and keeps sections whose check fails', async () => {
  let calls = 0;
  const slides = [
    { id: 'slide-1', narrative, diffHunks: [hunk] },
    { id: 'slide-2', narrative, diffHunks: [hunk] },
    { id: 'slide-3', narrative, diffHunks: [hunk] },
  ];
  // Paused before it starts: no call at all.
  const paused = await crossCheckNarratives({ slides, model: 'claude-opus-5-5', generate: () => (calls++, Promise.resolve(answer([]))), paused: () => true, pauseFrom: () => false });
  assert.deepEqual([calls, paused.stopped, paused.changed.size], [0, 'paused', 0]);
  // A failure that is not a limit skips that section; a usage-limit failure stops the rest.
  const errors = [new Error('bad gateway'), new Error('You have hit your usage limit')];
  const stopped = await crossCheckNarratives({
    slides,
    model: 'claude-opus-5-5',
    generate: () => (calls++, Promise.reject(errors.shift() ?? new Error('unexpected'))),
    paused: () => false,
    pauseFrom: (error) => /usage limit/.test(String(error)),
  });
  assert.equal(calls, 2, 'no call after the limit');
  assert.equal(stopped.stopped, 'paused');
  assert.equal(stopped.changed.size, 0);
  // Cancellation still cancels.
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(crossCheckNarratives({ slides, model: 'claude-opus-5-5', generate: () => Promise.resolve(answer([])), paused: () => false, pauseFrom: () => false, signal: controller.signal }));
});

void test('the setting is off unless chosen', () => {
  assert.equal(normalizeExplanationPreferences({}).crossCheck, undefined);
  assert.equal(normalizeExplanationPreferences({ crossCheck: 'yes' }).crossCheck, undefined);
  assert.equal(normalizeExplanationPreferences({ crossCheck: true }).crossCheck, true);
});

void test('a correction patches only a whole, unprotected quote; anything else marks the claim', async () => {
  const { safeQuoteAt, MIN_QUOTE_LENGTH } = await import('../lib/narrative-review');
  const line = '- Each worker spends its [[retry-budget]] in `retry(budget)` before ten retries.';
  assert.equal(safeQuoteAt(line, 'ten'), -1, `shorter than ${MIN_QUOTE_LENGTH} characters`);
  assert.equal(safeQuoteAt(line, 'ten retries'), line.indexOf('ten retries'));
  assert.equal(safeQuoteAt(line, 'en retries'), -1, 'not on a word boundary');
  assert.equal(safeQuoteAt(line, 'retry-budget'), -1, 'inside a term marker');
  assert.equal(safeQuoteAt(line, 'its [[retry'), -1, 'overlaps a term marker');
  assert.equal(safeQuoteAt(line, 'retry(budget)'), -1, 'inside a code span');
  assert.equal(safeQuoteAt('- Two retries and more retries.', 'retries'), -1, 'found more than once');
  const text = 'Each worker spends its [[retry-budget]] before giving up.';
  const claims = narrativeClaims(text);
  const applied = applyNarrativeCorrections(
    text,
    [{ claim: 0, quote: 'retry-budget', replacement: 'attempt-budget', note: 'The code calls it attempts.', evidence: [6] }],
    claims
  );
  assert.equal(applied.corrected, 0);
  assert.match(applied.narrative, /\[\[retry-budget\]\] before giving up\. \[Unconfirmed\]\(#gnosis-check:0\)$/, 'the marker is not split');
});
