import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OTHER_CHANGES_ID, freshSectionId, landOnSection, legacySectionId, sectionStableId, withStableIds } from '../lib/section-ids';
import { reduceExplanationProgress, explanationSteps, initialExplanationProgress } from '../lib/explanation-progress';

const numbered = (ids: (string | undefined)[]) => ids.map((stableId, index) => ({ stableId, slideNumber: index + 1, id: `slide-${index + 1}` }));

void test('an explanation saved before ids gets them from its numbers', () => {
  assert.equal(sectionStableId({ slideNumber: 3 }), legacySectionId(3));
  assert.equal(sectionStableId({ slideNumber: 3, stableId: 'sabc' }), 'sabc');
  assert.equal(sectionStableId({ slideNumber: 9, id: 'other-changes' }), OTHER_CHANGES_ID);
  // Old links to such an explanation still land: by its numbers.
  assert.deepEqual(landOnSection(numbered([undefined, undefined, undefined]), { id: 'n2', number: 2 }), { section: 2 });
});

void test('new sections get fresh ids; kept ones and Other changes keep theirs; no two share one', () => {
  let n = 0;
  const fresh = () => `s${++n}`;
  const slides = withStableIds<{ id: string; slideNumber: number; stableId?: string }>([...numbered(['keep', undefined, 'keep']), { id: 'other-changes', slideNumber: 4 }], fresh);
  assert.deepEqual(slides.map((slide) => slide.stableId), ['keep', 's1', 's2', OTHER_CHANGES_ID]);
  assert.match(freshSectionId(() => '0123456789ab-cdef'), /^s0123456789$/);
});

void test('a link lands on its section by id after the sections are numbered again', () => {
  const after = numbered(['new', 'kept-b', 'kept-a']);
  assert.deepEqual(landOnSection(after, { id: 'kept-a', number: 1 }), { section: 3 });
});

void test('a link to a section rewritten or removed lands on the nearest one that stayed, with a notice', () => {
  const before = numbered(['a', 'b', 'c', 'd']);
  const after = numbered(['a', 'x', 'd']);
  // "c" was rewritten: its neighbour after it ("d") stayed.
  assert.deepEqual(landOnSection(after, { id: 'c', number: 3 }, before), { section: 3, moved: true });
  // "b": after it "c" is gone, before it "a" stayed; nearer than "d".
  assert.deepEqual(landOnSection(after, { id: 'b', number: 2 }, before), { section: 1, moved: true });
  // Without the earlier version, the number it named, in range.
  assert.deepEqual(landOnSection(after, { id: 'gone', number: 7 }), { section: 3, moved: true });
  // A link that named only a number is exact.
  assert.deepEqual(landOnSection(after, { number: 2 }), { section: 2 });
  assert.equal(landOnSection([], { id: 'a' }), undefined);
  assert.equal(landOnSection(after, { id: 'gone' }), undefined);
});

void test('Activity shows an update’s one line after reading the PR', () => {
  let state = initialExplanationProgress();
  state = reduceExplanationProgress(state, { type: 'reuse', note: 'Kept 5 of 8 sections · rewrote 3' });
  const steps = explanationSteps(state);
  const at = steps.findIndex((step) => step.id === 'reuse');
  assert.equal(steps[at - 1].id, 'context');
  assert.deepEqual(steps[at].title.match(/\d+/g), ['5', '8', '3']);
});
