import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  revertSectionChange,
  sectionChange,
  sectionChangeIntact,
  sectionChanged,
  sectionFiles,
  sectionForViewedKey,
  sectionViewedState,
  toggleSection,
} from '../lib/section-viewed';
import { explanationFileParts } from '../lib/viewed-parts';
import type { DiffHunk, ReviewGuide } from '../lib/types';

const entry = (filePath: string, sliceId?: string): DiffHunk => ({
  filePath,
  hunkHeader: '@@ -1,3 +1,3 @@',
  content: ' a\n-b\n+B\n c',
  language: 'typescript',
  renderedHtml: '',
  ...(sliceId ? { sliceId, lineRanges: [{ start: 1, end: 2 }] } : {}),
});
const focused = (slides: DiffHunk[][]) =>
  explanationFileParts({
    slides: slides.map((diffHunks, i) => ({ id: `s${i + 1}`, diffHunks })) as unknown as ReviewGuide['slides'],
    focusedSections: { outside: [] },
  });
const only = (...paths: string[]) => (path: string) => paths.includes(path);
const none = () => false;
// a.ts shows in sections 1 and 2; b.ts only in section 1.
const SLIDES = [[entry('a.ts', 'a:1'), entry('b.ts', 'b:1')], [entry('a.ts', 'a:2')]];

void test("a section's files are its hunks' files and its listed images, once each", () => {
  assert.deepEqual(
    sectionFiles({
      diffHunks: [entry('a.ts'), entry('b.ts'), entry('a.ts')],
      affectedFiles: ['a.ts', 'notes.md', 'logo.png'],
    }),
    ['a.ts', 'b.ts', 'logo.png']
  );
  assert.deepEqual(sectionFiles({ diffHunks: [], affectedFiles: ['README.md'] }), []);
});

void test('without parts a section reads all, some or none of its files viewed', () => {
  const files = ['a.ts', 'b.ts'];
  assert.equal(sectionViewedState(files, undefined, 1, new Set(), none), 'none');
  assert.equal(sectionViewedState(files, undefined, 1, new Set(), only('a.ts')), 'some');
  assert.equal(sectionViewedState(files, undefined, 1, new Set(), only('a.ts', 'b.ts')), 'all');
  assert.equal(sectionViewedState([], undefined, 1, new Set(), none), 'empty');
});

void test('without parts the section marks its unviewed files, and unmarks its viewed ones', () => {
  const on = toggleSection(undefined, ['a.ts', 'b.ts'], 1, true, new Set(), only('a.ts'));
  assert.deepEqual(Object.fromEntries(on.viewed), { 'b.ts': true });
  const off = toggleSection(undefined, ['a.ts', 'b.ts'], 1, false, new Set(), only('a.ts', 'b.ts'));
  assert.deepEqual(Object.fromEntries(off.viewed), { 'a.ts': false, 'b.ts': false });
});

void test("with parts the section sees its parts; a file is viewed only when all its parts are seen", () => {
  const parts = focused(SLIDES);
  const first = toggleSection(parts, ['a.ts', 'b.ts'], 1, true, new Set(), none);
  assert.deepEqual([...first.seen].sort(), ['a:1', 'b:1']);
  // b.ts has one part, so it is viewed; a.ts waits for section 2.
  assert.deepEqual(Object.fromEntries(first.viewed), { 'b.ts': true });
  const viewed = only('b.ts');
  assert.equal(sectionViewedState(['a.ts', 'b.ts'], parts, 1, first.seen, viewed), 'all');
  assert.equal(sectionViewedState(['a.ts'], parts, 2, first.seen, viewed), 'none');
  const second = toggleSection(parts, ['a.ts'], 2, true, first.seen, viewed);
  assert.deepEqual(Object.fromEntries(second.viewed), { 'a.ts': true });
});

void test('with parts, unmarking a section unsees its parts and un-views their files', () => {
  const parts = focused(SLIDES);
  const off = toggleSection(parts, ['a.ts', 'b.ts'], 1, false, new Set(['a:1', 'a:2', 'b:1']), only('a.ts', 'b.ts'));
  assert.deepEqual([...off.seen], ['a:2']);
  assert.deepEqual(Object.fromEntries(off.viewed), { 'a.ts': false, 'b.ts': false });
});

void test('a section change taken back restores the seen parts and marks from before it', () => {
  const parts = focused(SLIDES);
  const before = new Set(['a:2']);
  const result = toggleSection(parts, ['a.ts', 'b.ts'], 1, true, before, none);
  assert.deepEqual(Object.fromEntries(result.viewed), { 'a.ts': true, 'b.ts': true });
  const change = sectionChange(1, before, result.seen, result.viewed);
  assert.ok(sectionChanged(change));
  const back = revertSectionChange(change, result.seen);
  assert.deepEqual([...back.seen], ['a:2']);
  assert.deepEqual(Object.fromEntries(back.viewed), { 'a.ts': false, 'b.ts': false });
  // A section already viewed changes nothing, so there is nothing to take back.
  const again = toggleSection(parts, ['a.ts', 'b.ts'], 1, true, result.seen, only('a.ts', 'b.ts'));
  assert.equal(sectionChanged(sectionChange(1, result.seen, again.seen, again.viewed)), false);
});

void test('Shift+V takes a change back only while its marks are still what it set', () => {
  const parts = focused(SLIDES);
  const before = new Set(['a:2']);
  const result = toggleSection(parts, ['a.ts', 'b.ts'], 1, true, before, none);
  const change = sectionChange(1, before, result.seen, result.viewed);
  assert.equal(sectionChangeIntact(change, result.seen, only('a.ts', 'b.ts')), true);
  // b.ts un-viewed by hand since: the change is no longer intact.
  assert.equal(sectionChangeIntact(change, result.seen, only('a.ts')), false);
  // A part it saw, unseen by hand since.
  const unseen = new Set([...result.seen].filter((unit) => unit !== 'b:1'));
  assert.equal(sectionChangeIntact(change, unseen, only('a.ts', 'b.ts')), false);
  // A part it unsaw, seen again by hand.
  const off = toggleSection(parts, ['a.ts'], 2, false, new Set(['a:1', 'a:2']), only('a.ts'));
  const offChange = sectionChange(2, new Set(['a:1', 'a:2']), off.seen, off.viewed);
  assert.equal(sectionChangeIntact(offChange, off.seen, none), true);
  assert.equal(sectionChangeIntact(offChange, new Set([...off.seen, 'a:2']), none), false);
});

void test('V marks the section being read, not one that kept focus after a scroll', () => {
  // Clicked in section 2, scrolled to 5: section 5.
  assert.equal(sectionForViewedKey(5, { section: 2, visible: false }, false), 5);
  assert.equal(sectionForViewedKey(5, { section: 2, visible: true }, false), 5);
  // Focus in the section being read.
  assert.equal(sectionForViewedKey(5, { section: 5, visible: true }, false), 5);
  assert.equal(sectionForViewedKey(5, undefined, false), 5);
  // A short last section never reaches the reading line: at the end, a focused one on screen below counts.
  assert.equal(sectionForViewedKey(5, { section: 6, visible: true }, true), 6);
  assert.equal(sectionForViewedKey(5, { section: 6, visible: true }, false), 5);
  assert.equal(sectionForViewedKey(5, { section: 6, visible: false }, true), 5);
  assert.equal(sectionForViewedKey(0, undefined, false), 0);
});
