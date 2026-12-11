import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cantTellItems,
  explanationCantTell,
  groupCantTell,
  MAX_EXPLANATION_CANT_TELL,
  MAX_SECTION_CANT_TELL,
  type CantTellInput,
} from '../lib/explanation-cant-tell';
import { validateExplanationSnapshot } from '../lib/explanation-snapshot';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { emptyGroundingStats } from '../lib/explanation-grounding-pass';
import type { ResearchSummary } from '../lib/explanation-verification';
import { exportFixtureReview } from './fixtures/explanation-export';
import { fixtureBrief } from './fixtures/explanation-brief';

const verification = (research?: Partial<ResearchSummary>, removed = 0) => ({
  context: {},
  grounding: { ...emptyGroundingStats(), checked: 3, removed },
  ...(research
    ? { research: true, researchRun: { topics: 0, planned: 0, lookups: 0, kept: 0, dropped: 0, downgraded: 0, ...research } }
    : {}),
});
const slides = (count: number, removed: Record<number, number> = {}): CantTellInput['slides'] =>
  Array.from({ length: count }, (_, i) => ({ title: `Section ${i + 1} title`, ...(removed[i] ? { groundingRemoved: removed[i] } : {}) }));

void test('no items: nothing anywhere', () => {
  const none = explanationCantTell({ slides: slides(3), verification: verification({ topics: 2, planned: 2 }) });
  assert.deepEqual(none.explanation, []);
  assert.deepEqual(none.sections, [[], [], []]);
  // Older explanations without a note or open points have none either.
  assert.deepEqual(explanationCantTell({ slides: slides(1) }).explanation, []);
});

void test('open questions: explanation-level items that name research, cut to their first sentence', () => {
  const long = `Does any caller rely on the old limit? ${'More context. '.repeat(40)}`;
  const items = cantTellItems({ slides: slides(2), openPoints: [long, '  ', 4, 'Is the retry safe for `flush`?'] });
  assert.deepEqual(
    items.map((item) => [item.source, item.section, item.text]),
    [
      ['open-question', undefined, 'Research left this open: Does any caller rely on the old limit?'],
      ['open-question', undefined, 'Research left this open: Is the retry safe for `flush`?'],
    ]
  );
});

void test('research skipped, timed out or failed: one item that says what was not checked', () => {
  const text = (run: Partial<ResearchSummary>) => cantTellItems({ slides: slides(2), verification: verification(run) }).map((item) => item.text);
  assert.match(text({ skipped: 'tiny' })[0], /^Research was skipped, so effects outside the diff weren't checked\.$/);
  assert.match(text({ skipped: 'timeout' })[0], /ran out of time/);
  assert.match(text({ skipped: 'failed' })[0], /didn't run/);
  assert.match(text({ skipped: 'timeout', topics: 2, planned: 5 })[0], /after 2 of 5 topics/);
  assert.match(text({ topics: 3, planned: 3, failed: 1 })[0], /failed for 1 topic,/);
  assert.deepEqual(text({ topics: 3, planned: 3 }), [], 'research that finished leaves nothing');
  // Research off: no research step is a choice, not something the explanation could not tell.
  assert.deepEqual(cantTellItems({ slides: slides(2), verification: verification() }), []);
  assert.ok(cantTellItems({ slides: slides(2), verification: verification({ skipped: 'tiny' }) }).every((item) => item.source === 'research'));
});

void test('grounding removals: a line in each section that lost claims, and one naming them for the explanation', () => {
  const result = explanationCantTell({ slides: slides(4, { 0: 2, 2: 1 }), verification: verification(undefined, 3) });
  assert.deepEqual(result.sections[0].map((item) => item.source), ['grounding']);
  assert.match(result.sections[0][0].text, /removed because the code didn't support them/);
  assert.deepEqual(result.sections[1], []);
  assert.equal(result.sections[2].length, 1);
  assert.equal(result.explanation.length, 1);
  assert.match(result.explanation[0].text, /“Section 1 title” and “Section 3 title”/);
  // More than two sections: the rest are counted.
  const many = explanationCantTell({ slides: slides(4, { 0: 1, 1: 1, 2: 1, 3: 1 }) });
  assert.match(many.explanation[0].text, /“Section 1 title”, “Section 2 title” and 2 other sections/);
  // A count saved only in the note (an older explanation, or the overview): one line without places.
  const old = explanationCantTell({ slides: slides(2), verification: verification(undefined, 2) });
  assert.deepEqual(old.explanation.map((item) => item.text), ["Some claims were removed because the code didn't support them."]);
  assert.deepEqual(old.sections, [[], []]);
  // A draft section is not counted.
  assert.deepEqual(explanationCantTell({ slides: [{ title: 'Draft', groundingRemoved: 2, draftStatus: 'writing' }] }).explanation, []);
});

void test('items are deduplicated per place and capped: 3 per section, 4 for the explanation', () => {
  const grouped = groupCantTell(
    [
      { text: 'Research left this open: Is it safe?', source: 'open-question' },
      { text: 'research left this open — is it safe', source: 'open-question' },
      ...Array.from({ length: 6 }, (_, i) => ({ text: `Explanation item ${i}.`, source: 'research' })),
      ...Array.from({ length: 5 }, (_, i) => ({ text: `Section item ${i}.`, source: 'coverage', section: 2 })),
      { text: 'Section item 0.', source: 'coverage', section: 1 },
      { text: 'Out of range.', source: 'coverage', section: 9 },
      { text: '   ', source: 'coverage', section: 1 },
    ],
    2
  );
  assert.equal(grouped.explanation.length, MAX_EXPLANATION_CANT_TELL);
  assert.equal(grouped.explanation.filter((item) => /is it safe/i.test(item.text)).length, 1, 'same words, once');
  assert.equal(grouped.sections[1].length, MAX_SECTION_CANT_TELL);
  assert.deepEqual(grouped.sections[0].map((item) => item.text), ['Section item 0.'], 'deduplicated within a place only');
});

void test('other sources feed in through the seam, after the saved ones', () => {
  const result = explanationCantTell({ slides: slides(2, { 1: 1 }) }, [
    { text: 'Research did not cover how callers use this.', source: 'coverage', section: 2 },
    { text: 'Research did not cover how callers use this.', source: 'coverage', section: 2 },
  ]);
  assert.deepEqual(result.sections[1].map((item) => item.source), ['grounding', 'coverage']);
});

const renderers = (): SnapshotRenderers => ({
  mermaid: (_source, dark) => Promise.resolve(`<svg viewBox="0 0 10 10" data-theme="${dark ? 'dark' : 'light'}"></svg>`),
  theme: () => 'gnosis-github-dark',
  diff: (file) => Promise.resolve(file.hunks.map(() => '<pre data-diff=""><code></code></pre>')),
});
const NOW = new Date('2026-12-10T12:00:00Z');

void test('an export holds the lines where the tab shows them, and they validate', async () => {
  const review = exportFixtureReview();
  review.brief = fixtureBrief();
  review.openPoints = ['Does any caller rely on the old limit?'];
  review.slides[1].groundingRemoved = 2;
  const snapshot = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  const expected = explanationCantTell(review);
  assert.deepEqual(snapshot.cantTell, expected.explanation.map((item) => item.text));
  assert.deepEqual(snapshot.sections[1].cantTell, expected.sections[1].map((item) => item.text));
  assert.equal(snapshot.sections[0].cantTell, undefined);
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(read.ok);
  assert.deepEqual(read.snapshot.cantTell, snapshot.cantTell);
  assert.deepEqual(read.snapshot.sections[1].cantTell, snapshot.sections[1].cantTell);
  // Too many items, or one that is not text, rejects the file.
  assert.equal(validateExplanationSnapshot({ ...snapshot, cantTell: ['a', 'b', 'c', 'd', 'e'] }).ok, false);
  assert.equal(validateExplanationSnapshot({ ...snapshot, cantTell: [4] }).ok, false);
  // Without a Brief, the explanation's items are not exported: only the Brief shows them.
  const plain = await buildExplanationSnapshot({ ...review, brief: undefined }, { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  assert.equal(plain.cantTell, undefined);
  assert.ok(plain.sections[1].cantTell?.length);
  // None at all: no field.
  const none = await buildExplanationSnapshot(exportFixtureReview(), { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  assert.ok(!('cantTell' in none) && none.sections.every((section) => !('cantTell' in section)));
});
