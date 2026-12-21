import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstUnreadBlock, focusedViewedNext, nextUnreadBlock, readingBlocks, unreadBlock, viewedAndNext, type ReadingBlock, type ViewedNext } from '../lib/explanation-viewed-next';
import { explanationFileParts, movedUnitId } from '../lib/viewed-parts';
import type { DiffHunk, ReviewGuide } from '../lib/types';

const entry = (filePath: string, sliceId?: string, hunkHeader = '@@ -1,3 +1,3 @@'): DiffHunk => ({
  filePath,
  hunkHeader,
  content: ' a\n-b\n+B\n c',
  language: 'typescript',
  renderedHtml: '',
  ...(sliceId ? { sliceId, lineRanges: [{ start: 1, end: 2 }] } : {}),
});
const slides = (sections: DiffHunk[][], images: string[][] = []) =>
  sections.map((diffHunks, i) => ({ id: `s${i + 1}`, title: `S${i + 1}`, diffHunks, affectedFiles: images[i] ?? [] }));
const review = (sections: DiffHunk[][], fs: ReviewGuide['focusedSections'] | null = { outside: [] }) => ({
  slides: slides(sections) as unknown as ReviewGuide['slides'],
  focusedSections: fs ?? undefined,
});
const outside = (filePath: string) => ({
  filePath,
  id: `${filePath}:left`,
  label: 'fn left',
  oldLines: [{ start: 9, end: 9 }],
  newLines: [],
  additions: 0,
  deletions: 1,
});
const none = () => false;
const only = (...paths: string[]) => (path: string) => paths.includes(path);
const at = (section: number, filePath: string, run = 0): ReadingBlock => ({ section, filePath, run });
/** Where Viewed & next goes: `section:file`, or at the end, `end, N earlier` and the first of them. */
const where = ({ next }: { next: ViewedNext }) =>
  next.block
    ? `${next.block.section}:${next.block.filePath}`
    : `end, ${next.earlier} earlier${next.first ? ` from ${next.first.section}:${next.first.filePath}` : ''}`;

void test('blocks are in reading order: sections in order, then their blocks, then images without hunks', () => {
  // a.ts returns after b.ts in section 1, so it has a second block there.
  const blocks = readingBlocks(
    slides(
      [
        [entry('a.ts', undefined, '@@ -1,3 +1,3 @@'), entry('b.ts'), entry('a.ts', undefined, '@@ -40,3 +40,3 @@')],
        [entry('c.ts')],
      ],
      [['logo.png'], ['c.ts']]
    )
  );
  assert.deepEqual(blocks, [at(1, 'a.ts'), at(1, 'b.ts'), at(1, 'a.ts', 1), at(1, 'logo.png'), at(2, 'c.ts')]);
});

void test('next is the next unread block in the section, then the first unread one in a later section', () => {
  const sections = [[entry('a.ts'), entry('b.ts'), entry('c.ts')], [entry('d.ts')]];
  const blocks = readingBlocks(slides(sections));
  // Without Focused sections, a block is unread while its file is not Viewed.
  assert.equal(where(viewedAndNext(undefined, blocks, at(1, 'a.ts'), new Set(), none)), '1:b.ts');
  assert.equal(where(viewedAndNext(undefined, blocks, at(1, 'a.ts'), new Set(), only('b.ts'))), '1:c.ts');
  assert.equal(where(viewedAndNext(undefined, blocks, at(1, 'a.ts'), new Set(), only('b.ts', 'c.ts'))), '2:d.ts');
  // It marks the file it starts from.
  assert.deepEqual(Object.fromEntries(viewedAndNext(undefined, blocks, at(1, 'a.ts'), new Set(), none).viewed), { 'a.ts': true });
});

void test('it never goes back: past the last unread block it stays, and counts the unread parts before it', () => {
  const blocks = readingBlocks(slides([[entry('a.ts'), entry('b.ts')], [entry('c.ts')]]));
  assert.equal(where(viewedAndNext(undefined, blocks, at(2, 'c.ts'), new Set(), none)), 'end, 2 earlier from 1:a.ts');
  assert.equal(where(viewedAndNext(undefined, blocks, at(1, 'b.ts'), new Set(), only('c.ts'))), 'end, 1 earlier from 1:a.ts');
  // Everything seen: nothing before either, and the block it started from is not counted.
  assert.equal(where(viewedAndNext(undefined, blocks, at(2, 'c.ts'), new Set(), only('a.ts', 'b.ts'))), 'end, 0 earlier');
  assert.equal(where(viewedAndNext(undefined, blocks, at(2, 'c.ts'), new Set(), only('a.ts', 'b.ts', 'c.ts'))), 'end, 0 earlier');
  // An unread block before a later one is passed over: next is the later one.
  assert.equal(where(viewedAndNext(undefined, blocks, at(1, 'b.ts'), new Set(), none)), '2:c.ts');
  // Go to first: the first unread block now, from the top.
  assert.deepEqual(firstUnreadBlock(blocks, undefined, new Set(), only('a.ts')), at(1, 'b.ts'));
  assert.equal(firstUnreadBlock(blocks, undefined, new Set(), only('a.ts', 'b.ts', 'c.ts')), undefined);
});

void test('earlier counts parts, a file in a section, not its blocks', () => {
  // a.ts has two blocks in section 1; both are one part.
  const blocks = readingBlocks(
    slides([[entry('a.ts', undefined, '@@ -1,3 +1,3 @@'), entry('b.ts'), entry('a.ts', undefined, '@@ -40,3 +40,3 @@')], [entry('c.ts')]])
  );
  assert.equal(where(viewedAndNext(undefined, blocks, at(2, 'c.ts'), new Set(), only('b.ts'))), 'end, 1 earlier from 1:a.ts');
});

void test("the file's other blocks in the same section share its part and are never next", () => {
  const blocks = readingBlocks(
    slides([[entry('a.ts', undefined, '@@ -1,3 +1,3 @@'), entry('b.ts'), entry('a.ts', undefined, '@@ -40,3 +40,3 @@')]])
  );
  assert.deepEqual(blocks.map((b) => `${b.filePath}#${b.run}`), ['a.ts#0', 'b.ts#0', 'a.ts#1']);
  assert.equal(where(viewedAndNext(undefined, blocks, at(1, 'a.ts', 0), new Set(), only('b.ts'))), 'end, 0 earlier');
  assert.deepEqual(nextUnreadBlock(blocks, at(1, 'a.ts', 1), (b) => b.filePath === 'a.ts'), { earlier: 0, first: undefined });
});

void test("split files: a part seen in one section leaves the file's part in another section unread", () => {
  // a.ts in sections 1 and 3; b.ts in section 2.
  const sections = [[entry('a.ts', 'a:1')], [entry('b.ts', 'b:1')], [entry('a.ts', 'a:3')]];
  const parts = explanationFileParts(review(sections));
  const blocks = readingBlocks(slides(sections));
  const first = viewedAndNext(parts, blocks, at(1, 'a.ts'), new Set(), none);
  assert.deepEqual([...first.seen], ['a:1']);
  assert.deepEqual(Object.fromEntries(first.viewed), {}, 'a.ts is not Viewed: section 3 still has its part');
  assert.equal(where(first), '2:b.ts');
  // b.ts seen too: on to a.ts in section 3, whose part is still unseen.
  const second = viewedAndNext(parts, blocks, at(2, 'b.ts'), first.seen, none);
  assert.equal(where(second), '3:a.ts');
  // Section 3's part completes a.ts, and nothing is left.
  const third = viewedAndNext(parts, blocks, at(3, 'a.ts'), second.seen, only('b.ts'));
  assert.deepEqual(Object.fromEntries(third.viewed), { 'a.ts': true });
  assert.equal(where(third), 'end, 0 earlier');
});

void test('code left out of every section ("rest in Changes") does not keep a block unread', () => {
  // a.ts has code no section shows: seeing its only part leaves it unviewed, but it is not next again.
  const sections = [[entry('a.ts', 'a:1')], [entry('b.ts', 'b:1')]];
  const parts = explanationFileParts(review(sections, { outside: [outside('a.ts')] }));
  const blocks = readingBlocks(slides(sections));
  const seen = viewedAndNext(parts, blocks, at(1, 'a.ts'), new Set(), none);
  assert.deepEqual(Object.fromEntries(seen.viewed), {}, 'a.ts stays unviewed: the rest is in Changes');
  assert.equal(where(seen), '2:b.ts');
  // From b.ts, a.ts (part seen, file unviewed) is not unread: nothing is left before it either.
  assert.equal(where(viewedAndNext(parts, blocks, at(2, 'b.ts'), seen.seen, none)), 'end, 0 earlier');
});

void test("a moved definition's old copy is seen with its new copy's block, and the old file's own part stays next", () => {
  // foo moved from a.ts to b.ts, shown in section 1; a.ts's own change shows in section 2.
  const foo: DiffHunk = {
    ...entry('b.ts', 'b:foo'),
    label: 'fn foo',
    movedFrom: { filePath: 'a.ts', startLine: 40, endLine: 52, body: 'identical' },
  };
  const sections = [[foo], [entry('a.ts', 'a:bar')]];
  const parts = explanationFileParts(review(sections));
  const blocks = readingBlocks(slides(sections));
  const first = viewedAndNext(parts, blocks, at(1, 'b.ts'), new Set(), none);
  assert.ok(first.seen.has(movedUnitId({ filePath: 'a.ts', startLine: 40, endLine: 52 })), 'The old copy is seen');
  assert.equal(where(first), '2:a.ts');
  // a.ts's own part seen: both its parts are, so it is Viewed, and nothing is left.
  const second = viewedAndNext(parts, blocks, at(2, 'a.ts'), first.seen, only('b.ts'));
  assert.deepEqual(Object.fromEntries(second.viewed), { 'a.ts': true });
  assert.equal(where(second), 'end, 0 earlier');
});

void test('V presses the focused block’s Viewed & next only where the block has one and shows', () => {
  const view = { getBoundingClientRect: () => ({ top: 0, bottom: 800 }) };
  const button = { click: () => {} };
  const focus = (block: { button: { click(): void } | null; top: number; bottom: number } | null) => ({
    closest: () =>
      block && {
        querySelector: () => block.button,
        getBoundingClientRect: () => ({ top: block.top, bottom: block.bottom }),
      },
  });
  assert.equal(focusedViewedNext(focus({ button, top: 0, bottom: 300 }), view), button);
  // A read-only Viewed mark, or a block that can't be marked, has no button: V marks the section instead.
  assert.equal(focusedViewedNext(focus({ button: null, top: 0, bottom: 300 }), view), undefined);
  // Scrolled away: focus does not follow a scroll.
  assert.equal(focusedViewedNext(focus({ button, top: -400, bottom: -10 }), view), undefined);
  assert.equal(focusedViewedNext(focus(null), view), undefined);
  assert.equal(focusedViewedNext(undefined, view), undefined);
});

void test('the end state is read again from the marks now: a part seen since leaves fewer earlier', () => {
  const blocks = readingBlocks(slides([[entry('a.ts'), entry('b.ts')], [entry('c.ts')]]));
  const from = at(2, 'c.ts');
  const end = (viewed: (path: string) => boolean) => nextUnreadBlock(blocks, from, unreadBlock(undefined, new Set(), viewed));
  assert.deepEqual(end(only('c.ts')), { earlier: 2, first: at(1, 'a.ts') });
  assert.deepEqual(end(only('c.ts', 'a.ts')), { earlier: 1, first: at(1, 'b.ts') });
  assert.deepEqual(end(only('c.ts', 'a.ts', 'b.ts')), { earlier: 0, first: undefined });
});

void test('a block not in the list is placed by its section: none of its section is passed over or counted earlier', () => {
  const blocks = readingBlocks(slides([[entry('a.ts')], [entry('b.ts'), entry('c.ts')], [entry('d.ts')]]));
  const unread = (block: ReadingBlock) => block.filePath !== 'gone.ts';
  // gone.ts is no longer one of section 2's blocks: section 2's own blocks are still ahead of it.
  assert.deepEqual(nextUnreadBlock(blocks, at(2, 'gone.ts'), unread), { block: at(2, 'b.ts'), earlier: 0 });
  const later = (block: ReadingBlock) => block.section !== 2 && block.section !== 3;
  assert.deepEqual(nextUnreadBlock(blocks, at(2, 'gone.ts'), later), { earlier: 1, first: at(1, 'a.ts') });
});

void test('a section still being written draws no code, so it has no blocks; later sections keep their numbers', () => {
  const sections = slides([[entry('a.ts')], [entry('b.ts')], [entry('c.ts')]]);
  const blocks = readingBlocks([sections[0], { ...sections[1], draftStatus: 'writing' as const }, sections[2]]);
  assert.deepEqual(blocks, [at(1, 'a.ts'), at(3, 'c.ts')]);
  assert.equal(where(viewedAndNext(undefined, blocks, at(1, 'a.ts'), new Set(), none)), '3:c.ts');
});
