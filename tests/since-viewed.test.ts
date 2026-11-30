import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SINCE_MAX_LINES,
  definiteFailure,
  trimKept,
  lastViewedRevision,
  sinceLines,
  sinceViewedKey,
  sinceViewedLines,
  type SinceViewedLines,
  type ViewedMarks,
} from '../lib/since-viewed';
import { nextStop } from '../lib/since-viewed-nav';
import { SINCE_LINE_DESCRIPTION, WRITTEN_LINE_DESCRIPTION, lineDescription } from '../lib/line-descriptions';

const text = (...lines: string[]) => lines.join('\n') + '\n';
const lines = (value: SinceViewedLines) => {
  if (value.kind !== 'lines') throw Error('not compared');
  return { changed: [...value.changed].sort((a, b) => a - b), runs: value.runs, removed: value.removed };
};

void test('lines added since the reader viewed the file are marked in new line numbers', () => {
  const result = lines(sinceViewedLines(text('a', 'b', 'c'), text('a', 'x', 'y', 'b', 'c')));
  assert.deepEqual(result.changed, [2, 3]);
  assert.deepEqual(result.runs, [[2, 3]]);
  assert.deepEqual(result.removed, []);
});

void test('a changed line is marked where it is now; it is not also a removal', () => {
  const result = lines(sinceViewedLines(text('a', 'b', 'c', 'd'), text('a', 'B', 'c', 'D')));
  assert.deepEqual(result.changed, [2, 4]);
  assert.deepEqual(result.runs, [
    [2, 2],
    [4, 4],
  ]);
  assert.deepEqual(result.removed, []);
});

void test('lines removed with nothing in their place are anchored to the new line below them', () => {
  const result = lines(sinceViewedLines(text('a', 'b', 'c', 'd', 'e'), text('a', 'd', 'e')));
  assert.deepEqual(result.changed, []);
  assert.deepEqual(result.removed, [{ at: 2, lines: ['b', 'c'] }]);
  // At the top, and at the end: one past the last line.
  assert.deepEqual(lines(sinceViewedLines(text('x', 'a'), text('a'))).removed, [{ at: 1, lines: ['x'] }]);
  assert.deepEqual(lines(sinceViewedLines(text('a', 'b', 'z'), text('a', 'b'))).removed, [{ at: 3, lines: ['z'] }]);
});

void test('moved code shows as removed where it was and changed where it went', () => {
  const before = text('function one() {}', 'function two() {}', 'keep 1', 'keep 2', 'keep 3');
  const after = text('function two() {}', 'keep 1', 'keep 2', 'keep 3', 'function one() {}');
  const result = lines(sinceViewedLines(before, after));
  assert.deepEqual(result.removed, [{ at: 1, lines: ['function one() {}'] }]);
  assert.deepEqual(result.changed, [5]);
});

void test('whitespace counts, line endings do not', () => {
  // A reindent is a change: indentation is code in some languages.
  assert.deepEqual(lines(sinceViewedLines(text('if x:', '  y'), text('if x:', '    y'))).changed, [2]);
  assert.deepEqual(lines(sinceViewedLines(text('a', 'b'), text('a', 'b '))).changed, [2]);
  // The same text with CRLF endings is the same, and so is a missing final line feed.
  assert.deepEqual(lines(sinceViewedLines('a\r\nb\r\nc\r\n', 'a\nb\nc\n')), { changed: [], runs: [], removed: [] });
  assert.deepEqual(lines(sinceViewedLines('a\nb', 'a\nb\n')), { changed: [], runs: [], removed: [] });
  assert.deepEqual(lines(sinceViewedLines('a\r\nb\r\n', 'a\r\nB\r\n')).changed, [2]);
  assert.deepEqual(sinceLines('a\r\n\r\nb'), ['a', '', 'b']);
});

void test('identical files have nothing to mark; new and emptied files are all changed or all removed', () => {
  assert.deepEqual(lines(sinceViewedLines(text('a', 'b'), text('a', 'b'))), { changed: [], runs: [], removed: [] });
  assert.deepEqual(lines(sinceViewedLines('', text('a', 'b'))).changed, [1, 2]);
  assert.deepEqual(lines(sinceViewedLines(text('a', 'b'), '')).removed, [{ at: 1, lines: ['a', 'b'] }]);
});

void test('huge files, and files that changed past recognition, are not compared', () => {
  const many = Array.from({ length: SINCE_MAX_LINES + 1 }, (_, i) => `x${i}`).join('\n');
  assert.deepEqual(sinceViewedLines(many, many), { kind: 'too-large' });
  assert.deepEqual(sinceViewedLines('a', 'b'.repeat(400_001)), { kind: 'too-large' });
  // Every line different, more than the edit limit allows.
  const old = Array.from({ length: 5_000 }, (_, i) => `old ${i}`).join('\n');
  const now = Array.from({ length: 5_000 }, (_, i) => `new ${i}`).join('\n');
  assert.deepEqual(sinceViewedLines(old, now), { kind: 'too-large' });
});

void test('a comparison is kept by PR, path and the two commits', () => {
  const key = sinceViewedKey('https://github.com/o/r/pull/1', 'src/a.ts', 'viewed', 'head');
  assert.equal(key, JSON.stringify(['since-viewed', 'https://github.com/o/r/pull/1', 'src/a.ts', 'viewed', 'head']));
  assert.notEqual(key, sinceViewedKey('https://github.com/o/r/pull/1', 'src/a.ts', 'head', 'viewed'));
  assert.notEqual(key, sinceViewedKey('https://github.com/o/r/pull/2', 'src/a.ts', 'viewed', 'head'));
  assert.notEqual(key, sinceViewedKey('https://github.com/o/r/pull/1', 'src/b.ts', 'viewed', 'head'));
});

const url = 'https://github.com/o/r/pull/1';
const revision = (path: string, base: string, head: string) => JSON.stringify([url, path, base, head]);
const at = (time: number) => `v1:abc@${time}`;

void test('the viewed commit is the head of the newest earlier Viewed mark of the file', () => {
  const one = revision('src/a.ts', 'base', 'h1'),
    two = revision('src/a.ts', 'base', 'h2'),
    three = revision('src/a.ts', 'base', 'h3');
  const state: ViewedMarks = {
    aliases: { [one]: 'c1', [two]: 'c2', [three]: 'c3' },
    marks: { c1: true, c2: true },
    prints: { c1: at(100), c2: at(200) },
  };
  assert.deepEqual(lastViewedRevision(state, three, [one, two, three]), { url, path: 'src/a.ts', baseSha: 'base', headSha: 'h2', at: 200 });
  // Older marks lose, whatever their order.
  assert.equal(lastViewedRevision({ ...state, prints: { c1: at(300), c2: at(200) } }, three, [one, two, three])?.headSha, 'h1');
});

void test('no earlier mark, or a file Viewed here, has no viewed commit', () => {
  const one = revision('src/a.ts', 'base', 'h1'),
    two = revision('src/a.ts', 'base', 'h2');
  assert.equal(lastViewedRevision({ aliases: { [one]: 'c1', [two]: 'c2' }, marks: {} }, two, [one, two]), undefined);
  // Unticked earlier: its mark is false.
  assert.equal(lastViewedRevision({ aliases: { [one]: 'c1', [two]: 'c2' }, marks: { c1: false } }, two, [one, two]), undefined);
  // Viewed in this revision.
  assert.equal(lastViewedRevision({ aliases: { [one]: 'c1', [two]: 'c2' }, marks: { c1: true, c2: true } }, two, [one, two]), undefined);
  // A commit's or a topic's key is not a PR file revision.
  assert.equal(lastViewedRevision({ aliases: {}, marks: { c1: true } }, `commit:${two}`, [one]), undefined);
});

void test('a revision with the same content is the same review, not an earlier one', () => {
  // A new head that left the file alone keeps its alias, and its mark.
  const one = revision('src/a.ts', 'base', 'h1'),
    two = revision('src/a.ts', 'base', 'h2'),
    three = revision('src/a.ts', 'base', 'h3');
  const state: ViewedMarks = { aliases: { [one]: 'c1', [two]: 'c2', [three]: 'c2' }, marks: { c1: true }, prints: { c1: at(1) } };
  assert.equal(lastViewedRevision(state, three, [one, two, three])?.headSha, 'h1');
  // A mark made before aliases were known is read under the raw revision key.
  assert.equal(lastViewedRevision({ aliases: { [two]: 'c2' }, marks: { [one]: true } }, two, [one, two])?.headSha, 'h1');
  // A renamed file's earlier revision is under its old path.
  const old = revision('src/old.ts', 'base', 'h1');
  assert.deepEqual(lastViewedRevision({ aliases: { [old]: 'o1', [two]: 'c2' }, marks: { o1: true } }, two, [old, two])?.path, 'src/old.ts');
});

void test('only revisions registered before the one shown count: an older revision never compares with a later mark', () => {
  const one = revision('src/a.ts', 'base', 'h1'),
    two = revision('src/a.ts', 'base', 'h2'),
    three = revision('src/a.ts', 'base', 'h3');
  const state: ViewedMarks = {
    aliases: { [one]: 'c1', [two]: 'c2', [three]: 'c3' },
    marks: { c1: true, c3: true },
    prints: { c1: at(100), c3: at(300) },
  };
  // An explanation of h2, after the reader viewed h3: only h1 is before it.
  assert.equal(lastViewedRevision(state, two, [one, two, three])?.headSha, 'h1');
  assert.equal(lastViewedRevision({ ...state, marks: { c3: true } }, two, [one, two, three]), undefined);
  // A revision not registered has no place in the order: nothing is compared.
  assert.equal(lastViewedRevision(state, revision('src/a.ts', 'base', 'h9'), [one, two, three]), undefined);
});

void test('between marks of the same time, or without one, the later registered revision wins', () => {
  const one = revision('src/a.ts', 'base', 'h1'),
    two = revision('src/a.ts', 'base', 'h2'),
    three = revision('src/a.ts', 'base', 'h3');
  const aliases = { [one]: 'c1', [two]: 'c2', [three]: 'c3' };
  assert.equal(lastViewedRevision({ aliases, marks: { c1: true, c2: true } }, three, [one, two, three])?.headSha, 'h2');
  assert.equal(lastViewedRevision({ aliases, marks: { c1: true, c2: true }, prints: { c1: at(5), c2: at(5) } }, three, [one, two, three])?.headSha, 'h2');
  // A timed mark still beats an older-format one with none.
  assert.equal(lastViewedRevision({ aliases, marks: { c1: true, c2: true }, prints: { c1: at(5) } }, three, [one, two, three])?.headSha, 'h1');
});

void test('y goes to the first stop below the top of the code, Shift+Y to the last above it', () => {
  const target = { landing: () => 100 };
  const stops = [10, 102, 103, 150, 400].map((y, line) => ({ y, line, target }));
  // A stop at the landing place, or within a few pixels of it, is the one a jump just landed on.
  assert.equal(nextStop(stops, 1)?.y, 150);
  assert.equal(nextStop(stops, -1)?.y, 10);
  assert.equal(nextStop([{ y: 50, line: 1, target }], 1), undefined);
  assert.equal(nextStop([{ y: 500, line: 1, target }], -1), undefined);
});

void test('after a press, y goes on by order from its stop, though the view could not bring it up to the top', () => {
  const target = { landing: () => 100 };
  // Near the end of the diff: the view scrolled as far as it goes, and the stops sit low on the screen.
  const stops = [600, 640, 700].map((y, i) => ({ y, line: i + 1, target }));
  assert.equal(nextStop(stops, 1, { target, line: 1 })?.line, 2);
  assert.equal(nextStop(stops, 1, { target, line: 2 })?.line, 3);
  assert.equal(nextStop(stops, 1, { target, line: 3 }), undefined);
  assert.equal(nextStop(stops, -1, { target, line: 2 })?.line, 1);
  assert.equal(nextStop(stops, -1, { target, line: 1 }), undefined);
  // A last stop the diff no longer has: the view decides.
  assert.equal(nextStop(stops, 1, { target, line: 9 })?.line, 1);
});

void test('only failures that will happen again are kept: others are tried again', () => {
  assert.equal(definiteFailure(new Error('This binary file has no text preview.')), true);
  assert.equal(definiteFailure(new Error('This file is too large to preview.')), true);
  assert.equal(definiteFailure(new Error('Reload this PR’s file list before opening the file.')), true);
  assert.equal(definiteFailure(new Error('GitHub could not load this data (HTTP 503).')), false);
  assert.equal(definiteFailure(new Error('Failed to fetch')), false);
  assert.equal(definiteFailure('aborted'), false);
});

void test('kept comparisons drop oldest first, never one a mounted diff shows', () => {
  const kept = new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4]]);
  trimKept(kept, 2, new Set(['a']));
  assert.deepEqual([...kept.keys()], ['a', 'd']);
  // All pinned: more than the limit stay.
  const all = new Map([['a', 1], ['b', 2]]);
  trimKept(all, 1, new Set(['a', 'b']));
  assert.deepEqual([...all.keys()], ['a', 'b']);
});

void test('a row with two marks describes both: neither mark overwrites the other', () => {
  const has = (...marks: string[]) => (attribute: string) => marks.includes(attribute);
  assert.equal(lineDescription(has('data-since-line')), SINCE_LINE_DESCRIPTION);
  assert.equal(lineDescription(has('data-written-line')), WRITTEN_LINE_DESCRIPTION);
  assert.equal(lineDescription(has('data-written-line', 'data-since-line')), `${WRITTEN_LINE_DESCRIPTION} ${SINCE_LINE_DESCRIPTION}`);
  assert.equal(lineDescription(has()), undefined);
});
