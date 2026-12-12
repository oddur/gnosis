import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cantTellItems,
  explanationCantTell,
  explanationVerificationNote,
  fitCodePoints,
  shortQuestion,
  type CantTellItem,
  groupCantTell,
  MAX_EXPLANATION_CANT_TELL,
  MAX_SECTION_CANT_TELL,
  type CantTellInput,
} from '../lib/explanation-cant-tell';
import { sectionCloser, validateExplanationSnapshot, VERIFICATION_MAX } from '../lib/explanation-snapshot';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { emptyGroundingStats } from '../lib/explanation-grounding-pass';
import type { ResearchSummary } from '../lib/explanation-verification';
import { exportFixtureReview } from './fixtures/explanation-export';
import { fixtureBrief } from './fixtures/explanation-brief';
import { MAX_OPEN_POINTS } from '../lib/open-points';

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

void test('open questions: only those the open points list does not show become items', () => {
  // The list beside the items shows these: no item repeats them.
  assert.deepEqual(cantTellItems({ slides: slides(2), openPoints: ['Does any caller rely on the old limit?', '  ', 4] }), []);
  const many = Array.from({ length: MAX_OPEN_POINTS + 1 }, (_, i) => `Question ${i + 1}?`);
  const items = cantTellItems({ slides: slides(2), openPoints: ['  ', ...many] });
  assert.deepEqual(summary(items), [['open-question', undefined]]);
  assert.match(items[0].text, /^Research left this open: /);
  assert.match(items[0].text, new RegExp(`Question ${MAX_OPEN_POINTS + 1}\\?$`));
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

void test('grounding removals are not unknowns: no item, and the verification line names where they were', () => {
  const input = { slides: slides(4, { 0: 2, 2: 1 }), verification: verification(undefined, 3), overviewGroundingRemoved: 0 };
  const result = explanationCantTell(input);
  assert.deepEqual(result.explanation, []);
  assert.deepEqual(result.sections, [[], [], [], []]);
  const note = explanationVerificationNote(input) ?? '';
  assert.match(note, /3 claims removed/);
  assert.match(note, /Section 1 title.*Section 3 title/);
  assert.doesNotMatch(note, /Section 2 title|overview/);
  // More than two sections: the rest are counted. The overview is named when it lost claims, with or without a Brief.
  const many = explanationVerificationNote({ slides: slides(4, { 0: 1, 1: 1, 2: 1, 3: 1 }), verification: verification(undefined, 5), overviewGroundingRemoved: 1 }) ?? '';
  assert.match(many, /2 other sections and the overview/);
  // With a Brief the overview's text is hidden: the line does not name it.
  const brief = explanationVerificationNote({ slides: slides(2, { 0: 1 }), verification: verification(undefined, 2), overviewGroundingRemoved: 1 }, { overviewShown: false }) ?? '';
  assert.match(brief, /Section 1 title/);
  assert.doesNotMatch(brief, /overview/);
  // A draft section is not named; saved before the counts, the line has the total without places.
  const draft = explanationVerificationNote({ slides: [{ title: 'Draft', groundingRemoved: 2, draftStatus: 'writing' }], verification: verification(undefined, 2) }) ?? '';
  assert.match(draft, /2 claims removed/);
  assert.doesNotMatch(draft, /Draft|from/);
  // No note saved: no line.
  assert.equal(explanationVerificationNote({ slides: slides(2, { 0: 1 }) }), undefined);
});

void test('long section titles are cut in the verification line, and the exported note always validates', async () => {
  const review = exportFixtureReview();
  review.verification = verification(undefined, 4);
  review.slides.forEach((slide, index) => {
    slide.title = `${index} ${'a very long section title '.repeat(38)}`; // Near the snapshot's 1000-character title limit.
    slide.groundingRemoved = 1;
  });
  const note = explanationVerificationNote(review) ?? '';
  for (const quote of note.match(/“[^”]*”/g) ?? []) assert.ok(quote.length <= 82 && quote.endsWith('…”'), quote);
  // Cut by code points: an emoji at the cut is kept whole or left out, never split.
  assert.equal(fitCodePoints('ab😀cd', 4), 'ab😀…');
  assert.equal(fitCodePoints('ab😀', 3), 'ab😀');
  const snapshot = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  assert.ok(snapshot.verification && snapshot.verification.length <= VERIFICATION_MAX);
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(read.ok, JSON.stringify(read).slice(0, 300));
});

void test('the verification line leaves out what a research item already says', () => {
  const note = (run: Partial<ResearchSummary>) => explanationVerificationNote({ slides: slides(2), verification: verification(run) }) ?? '';
  // Skipped whole by a timeout or a failure: the item says it, the line does not.
  for (const skipped of ['timeout', 'failed', 'unavailable'] as const) {
    assert.equal(cantTellItems({ slides: slides(2), verification: verification({ skipped }) }).length, 1, skipped);
    assert.doesNotMatch(note({ skipped }), /Research/, skipped);
  }
  // Stopped part way: the line keeps what research did, not what stopped it.
  const partial = note({ skipped: 'timeout', topics: 2, planned: 4, failed: 1, lookups: 3 });
  assert.match(partial, /Researched 2 of 4 topics/);
  assert.doesNotMatch(partial, /limit|failed/);
  // Skipped by design: no item, so the line says why.
  assert.match(note({ skipped: 'tiny' }), /Research was skipped/);
  assert.match(note({ topics: 3, planned: 3, lookups: 2 }), /Researched 3 topics/);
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
  const result = explanationCantTell({ slides: slides(2, { 1: 1 }), verification: verification({ skipped: 'timeout' }) }, [
    { text: 'Research did not cover how callers use this.', source: 'coverage', section: 2 },
    { text: 'Research did not cover how callers use this.', source: 'coverage', section: 2 },
    { text: 'Callers were not read.', source: 'coverage' },
  ]);
  assert.deepEqual(result.sections[1].map((item) => item.source), ['coverage']);
  assert.deepEqual(result.explanation.map((item) => item.source), ['research', 'coverage']);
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
  review.verification = verification({ skipped: 'timeout' }, 2);
  const snapshot = await buildExplanationSnapshot(review, { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  const expected = explanationCantTell(review);
  assert.deepEqual(snapshot.cantTell, expected.explanation.map((item) => item.text));
  assert.deepEqual(summary(expected.explanation), [['research', undefined]], 'the open point is listed once, in Open points');
  assert.ok(snapshot.sections.every((section) => !('cantTell' in section)), 'removals are not unknowns');
  // The note is the tab's: the removals named, the research timeout left to the item.
  assert.equal(snapshot.verification, explanationVerificationNote(review));
  assert.match(snapshot.verification ?? '', new RegExp(review.slides[1].title.slice(0, 12)));
  assert.doesNotMatch(snapshot.verification ?? '', /Research/);
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(read.ok);
  assert.deepEqual(read.snapshot.cantTell, snapshot.cantTell);
  // Too many items, or one that is not text, rejects the file.
  assert.equal(validateExplanationSnapshot({ ...snapshot, cantTell: ['a', 'b', 'c', 'd', 'e'] }).ok, false);
  assert.equal(validateExplanationSnapshot({ ...snapshot, cantTell: [4] }).ok, false);
  // One section, no overview: the items close its prose (lib/explanation-snapshot.ts sectionCloser).
  const one = await buildExplanationSnapshot({ ...review, brief: undefined, slides: [review.slides[0]] }, { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  assert.ok(one.cantTell?.length && !one.overview);
  assert.deepEqual(sectionCloser(one, 0).cantTell, one.cantTell);
  // Removals but no unknowns: no "Can't tell" at all.
  const removalsOnly = await buildExplanationSnapshot({ ...review, verification: verification(undefined, 2) }, { code: 'none', gnosisVersion: '1', now: NOW }, renderers());
  assert.ok(!('cantTell' in removalsOnly) && removalsOnly.sections.every((section) => !('cantTell' in section)));
  assert.match(removalsOnly.verification ?? '', /2 claims removed/);
});
