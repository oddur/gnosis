import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cantTellItems,
  cantTellTop,
  explanationCantTell,
  shortQuestion,
  type CantTellItem,
  groupCantTell,
  MAX_EXPLANATION_CANT_TELL,
  MAX_SECTION_CANT_TELL,
  type CantTellInput,
} from '../lib/explanation-cant-tell';
import { sectionCloser, validateExplanationSnapshot } from '../lib/explanation-snapshot';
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

const summary = (items: readonly CantTellItem[]) => items.map((item) => [item.source, item.section]);

void test('no items: nothing anywhere', () => {
  const none = explanationCantTell({ slides: slides(3), verification: verification({ topics: 2, planned: 2 }) });
  assert.deepEqual(none.explanation, []);
  assert.deepEqual(none.sections, [[], [], []]);
  // Older explanations without a note or open points have none either.
  assert.deepEqual(explanationCantTell({ slides: slides(1) }).explanation, []);
});

void test('open questions: explanation-level items that name research', () => {
  const items = cantTellItems({ slides: slides(2), openPoints: ['Does any caller rely on the old limit?', '  ', 4] });
  assert.deepEqual(summary(items), [['open-question', undefined]]);
  assert.match(items[0].text, /^Research left this open: /);
  assert.match(items[0].text, /old limit\?$/);
});

void test('an open question is cut at its first question mark, never inside code or a link', () => {
  // A leading statement or "e.g." does not end it: only a question mark does.
  assert.equal(shortQuestion('The limit moved, e.g. to 8. Does any caller rely on it? More context.'), 'The limit moved, e.g. to 8. Does any caller rely on it?');
  // A question mark inside a code span or a link is not the end.
  assert.equal(shortQuestion('Is `a?.b` ever null? Then more.'), 'Is `a?.b` ever null?');
  assert.equal(shortQuestion('Does [this?](https://x.test/?q=1) apply? Rest.'), 'Does [this?](https://x.test/?q=1) apply?');
  // No question mark: the whole point.
  assert.equal(shortQuestion('Callers outside the diff were not read. Check them.'), 'Callers outside the diff were not read. Check them.');
  // Too long: cut with an ellipsis, and a code span that would be cut is left out whole.
  const long = shortQuestion(`${'word '.repeat(46)}\`${'x'.repeat(30)}\` tail?`);
  assert.ok(long.endsWith('…') && long.length <= 240, long);
  assert.equal((long.match(/`/g) ?? []).length % 2, 0, `no open code span: ${long}`);
  // A mark followed by closing emphasis or a quote ends the question too.
  assert.equal(shortQuestion('Is it *really safe?* More.'), 'Is it *really safe?*');
  assert.equal(shortQuestion('Is it “safe?” More.'), 'Is it “safe?”');
  // A cut never leaves emphasis open: the open run goes with the rest.
  const bold = shortQuestion(`${'word '.repeat(40)}**${'bold '.repeat(20)}** tail?`);
  assert.ok(bold.endsWith('…') && !bold.includes('**'), bold);
  const link = shortQuestion(`${'word '.repeat(46)}[a link](https://x.test/${'p'.repeat(30)}) tail?`);
  assert.ok(!link.includes('[') && link.endsWith('…'), link);
});

void test('research: an item only when it was meant to run and did not finish', () => {
  const items = (run: Partial<ResearchSummary>) => cantTellItems({ slides: slides(2), verification: verification(run) });
  const text = (run: Partial<ResearchSummary>) => items(run).map((item) => item.text).join(' | ');
  assert.match(text({ skipped: 'timeout' }), /ran out of time/);
  assert.match(text({ skipped: 'failed' }), /didn't run/);
  assert.match(text({ skipped: 'unavailable' }), /didn't run/);
  assert.match(text({ skipped: 'timeout', topics: 2, planned: 5 }), /after 2 of 5 topics/);
  // A timeout is reported even when every planned topic was counted.
  assert.match(text({ skipped: 'timeout', topics: 3, planned: 3 }), /time limit/);
  // A timeout and failed topics: both.
  const both = text({ skipped: 'timeout', topics: 2, planned: 4, failed: 1 });
  assert.match(both, /time limit/);
  assert.match(both, /failed for 1 topic/);
  assert.match(text({ topics: 3, planned: 3, failed: 2 }), /failed for 2 topics/);
  assert.ok(items({ skipped: 'timeout' }).every((item) => item.source === 'research' && item.section === undefined));
  // Finished, or skipped by design (the note says why): nothing.
  for (const skipped of ['no-questions', 'tiny', 'docs-only', 'single-pass', 'local'] as const)
    assert.deepEqual(items({ skipped }), [], skipped);
  assert.deepEqual(items({ topics: 3, planned: 3 }), []);
  // Research off: no research step is a choice.
  assert.deepEqual(cantTellItems({ slides: slides(2), verification: verification() }), []);
});

void test('grounding removals: a line in each section that lost claims, and one naming them for the explanation', () => {
  const result = explanationCantTell({ slides: slides(4, { 0: 2, 2: 1 }), verification: verification(undefined, 3), overviewGroundingRemoved: 0 });
  assert.deepEqual(summary(result.sections[0]), [['grounding', 1]]);
  assert.match(result.sections[0][0].text, /removed/);
  assert.deepEqual(result.sections[1], []);
  assert.deepEqual(summary(result.sections[2]), [['grounding', 3]]);
  assert.deepEqual(summary(result.explanation), [['grounding', undefined]]);
  assert.match(result.explanation[0].text, /Section 1 title.*Section 3 title/);
  // More than two sections: the rest are counted.
  const many = explanationCantTell({ slides: slides(4, { 0: 1, 1: 1, 2: 1, 3: 1 }) });
  assert.match(many.explanation[0].text, /2 other sections/);
  // A single section says it in its own line: no explanation-level line naming it.
  const single = explanationCantTell({ slides: slides(1, { 0: 1 }), overviewGroundingRemoved: 0 }, [], 'single');
  assert.deepEqual(single.explanation, []);
  assert.deepEqual(summary(single.sections[0]), [['grounding', 1]]);
  // A draft section is not counted.
  assert.deepEqual(explanationCantTell({ slides: [{ title: 'Draft', groundingRemoved: 2, draftStatus: 'writing' }] }).explanation, []);
});

void test('overview removals: listed only where the overview text shows; older explanations get one line', () => {
  const input = { slides: slides(2), verification: verification(undefined, 2), overviewGroundingRemoved: 2 };
  assert.deepEqual(explanationCantTell(input, [], 'brief').explanation, [], 'the Brief hides the overview');
  const overview = explanationCantTell(input, [], 'overview').explanation;
  assert.deepEqual(summary(overview), [['grounding', undefined]]);
  assert.match(overview[0].text, /overview/);
  // A single section that shows the overview's summary under it lists the overview's removals; one that does not, none.
  const one = { slides: slides(1), verification: verification(undefined, 1), overviewGroundingRemoved: 1 };
  assert.deepEqual(summary(explanationCantTell(one, [], 'single-summary').explanation), [['grounding', undefined]]);
  assert.match(explanationCantTell(one, [], 'single-summary').explanation[0].text, /overview/);
  assert.deepEqual(explanationCantTell(one, [], 'single').explanation, []);
  // Saved before the counts: one line without places where the overview text may show; none in the Brief, which hides it.
  for (const top of ['overview', 'single', 'single-summary'] as const) {
    const old = explanationCantTell({ slides: slides(2), verification: verification(undefined, 2) }, [], top);
    assert.deepEqual(summary(old.explanation), [['grounding', undefined]], top);
    assert.deepEqual(old.sections, [[], []]);
  }
  assert.deepEqual(explanationCantTell({ slides: slides(2), verification: verification(undefined, 2) }, [], 'brief').explanation, []);
  assert.equal(cantTellTop(true, 3), 'brief');
  assert.equal(cantTellTop(false, 3), 'overview');
  assert.equal(cantTellTop(true, 1), 'single');
  assert.equal(cantTellTop(false, 1, true), 'single-summary');
});

void test('a section title in the grounding sentence has its Markdown escaped', () => {
  const [item] = cantTellItems({ slides: [{ title: 'Fix `parse` in *core* [docs]', groundingRemoved: 1 }, { title: 'Other' }] });
  assert.match(item.text, /\\`parse\\`/);
  assert.match(item.text, /\\\*core\\\*/);
  assert.match(item.text, /\\\[docs\\\]/);
});


void test('items are deduplicated per place and capped: 3 per section, 4 for the explanation', () => {
  const grouped = groupCantTell(
    [
      { text: 'Research left this open: Is it safe?', source: 'open-question' },
      { text: '  research left   this open: is it safe ', source: 'open-question' },
      { text: 'Research left this open: is it `safe`?', source: 'open-question' },
      ...Array.from({ length: 6 }, (_, i) => ({ text: `Explanation item ${i}.`, source: 'research' })),
      ...Array.from({ length: 5 }, (_, i) => ({ text: `Section item ${i}.`, source: 'coverage', section: 2 })),
      { text: 'Section item 0.', source: 'coverage', section: 1 },
      { text: 'Out of range.', source: 'coverage', section: 9 },
      { text: '   ', source: 'coverage', section: 1 },
    ],
    2
  );
  assert.equal(grouped.explanation.length, MAX_EXPLANATION_CANT_TELL);
  assert.equal(grouped.explanation.filter((item) => /is it safe/i.test(item.text)).length, 1, 'same text, once');
  assert.equal(grouped.explanation.filter((item) => /`safe`/.test(item.text)).length, 1, 'code marks make another item');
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
  // Without a Brief, the explanation's items still go in, for the overview; the overview's removals only there.
  const plain = await buildExplanationSnapshot({ ...review, brief: undefined, overviewGroundingRemoved: 1 }, { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  assert.ok(plain.cantTell?.some((item) => /overview/.test(item)), JSON.stringify(plain.cantTell));
  assert.ok(plain.sections[1].cantTell?.length);
  const withBrief = await buildExplanationSnapshot({ ...review, overviewGroundingRemoved: 1 }, { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  assert.ok(!withBrief.cantTell?.some((item) => /overview/.test(item)), 'the Brief hides the overview: no line for it');
  // One section, no overview: the items close its prose (lib/explanation-snapshot.ts sectionCloser).
  const one = await buildExplanationSnapshot({ ...review, brief: undefined, slides: [review.slides[0]] }, { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  assert.ok(one.cantTell?.length && !one.overview);
  assert.deepEqual(sectionCloser(one, 0).cantTell, one.cantTell);
  // None at all: no field.
  const none = await buildExplanationSnapshot(exportFixtureReview(), { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  assert.ok(!('cantTell' in none) && none.sections.every((section) => !('cantTell' in section)));
});
