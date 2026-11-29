import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outlineListing } from '../lib/outline-listing';
import { reviewGapHunks } from '../lib/review-gap-hunks';
import {
  foldSymbols,
  onOutlines,
  outlineEntries,
  outlineSignature,
  outlinesVersion,
  peekOutline,
  publishOutline,
  qualifiedSymbolName,
  sectionSymbols,
  symbolCounts,
} from '../lib/section-symbols';
import type { MoveMark } from '../lib/moved-symbols-store';
import type { SyntaxDefinition } from '../lib/syntax-scope';
import type { DiffHunk } from '../lib/types';

const def = (kind: SyntaxDefinition['kind'], name: string, start: number, end: number): SyntaxDefinition => ({
  kind,
  name,
  label: name,
  crumb: name,
  start,
  end,
  signatureEnd: start,
});

// Old file:                       New file:
// 1 export class Store {          1 export class Store {
// 2   flush() {                   2   flush() {
// 3     return 0;                 3     return 1;
// 4   }                           4   }
// 5 }                             5   added() {
// 6 function legacy() {           6     return 2;
// 7   return 0;                   7   }
// 8 }                             8 }
const storeHunk: DiffHunk = {
  filePath: 'src/store.ts',
  hunkHeader: '@@ -1,8 +1,8 @@',
  content: [
    ' export class Store {',
    '   flush() {',
    '-    return 0;',
    '+    return 1;',
    '   }',
    '+  added() {',
    '+    return 2;',
    '+  }',
    ' }',
    '-function legacy() {',
    '-  return 0;',
    '-}',
  ].join('\n'),
  language: 'typescript',
  renderedHtml: '',
};
const hunks = reviewGapHunks([storeHunk], { status: 'modified' }).hunks;
const before = [def('class', 'Store', 1, 5), def('method', 'flush', 2, 4), def('function', 'legacy', 6, 8)];
const after = [def('class', 'Store', 1, 8), def('method', 'flush', 2, 4), def('method', 'added', 5, 7)];
const listed = (options: Parameters<typeof outlineListing>[2], sides: { after?: SyntaxDefinition[]; before?: SyntaxDefinition[] } = { after, before }) =>
  outlineListing(hunks, sides, options)?.symbols.map((s) => [s.id, s.change]);

void test('the outline lists what the hunks change, with the old side for removed symbols', () => {
  assert.deepEqual(listed({}), [
    ['class:Store>method:flush', 'modified'],
    ['class:Store>method:added', 'added'],
    ['function:legacy', 'removed'],
  ]);
});

void test('while the old side is being parsed the outline waits, so nothing is listed as modified first', () => {
  assert.equal(listed({ beforeParsing: true }, { after }), undefined);
  assert.equal(listed({ beforeParsing: true }), undefined);
  assert.equal(listed({}, {}), undefined);
});

void test('an old side that never parses leaves the new side: nothing waits for it', () => {
  // Without the old tree, deleted lines count towards the new file's symbol around where they were.
  // Here that is the class around legacy's old lines: its own lines are its Body item.
  assert.deepEqual(listed({}, { after }), [
    ['class:Store>method:flush', 'modified'],
    ['class:Store>method:added', 'added'],
    ['class:Store>@body', 'modified'],
  ]);
});

void test('quiet lines and moves are left out as the outline leaves them', () => {
  // The reader hides flush's change as noise.
  assert.deepEqual(listed({ quietLines: new Set(['b3', 'a3']) }), [
    ['class:Store>method:added', 'added'],
    ['function:legacy', 'removed'],
  ]);
  // legacy moved to another file: its old copy is no item here.
  const moved = { side: 'before', kind: 'function', name: 'legacy', label: 'legacy', start: 6, end: 8, signatureEnd: 6 } as MoveMark;
  assert.deepEqual(listed({ marks: [moved] }), [
    ['class:Store>method:flush', 'modified'],
    ['class:Store>method:added', 'added'],
  ]);
});

void test("the line names the outline's entries: qualified, a body as its container, going to where each change starts", () => {
  const listing = outlineListing(hunks, { after, before });
  assert.ok(listing);
  const entries = outlineEntries({ symbols: listing.symbols, lines: listing.lines }, 'src/store.ts');
  assert.deepEqual(
    entries.map((s) => [s.name, s.change, s.goTo]),
    [
      ['Store.flush', 'modified', { line: 3, side: 'after' }],
      ['Store.added', 'added', { line: 5, side: 'after' }],
      ['legacy', 'removed', { line: 6, side: 'before' }],
    ]
  );
  // A container's own lines are its Body entry, named as the container; the top level is no symbol.
  const fallback = outlineListing(hunks, { after });
  assert.ok(fallback);
  const top = { ...fallback.symbols[0], id: '@top' };
  assert.deepEqual(
    outlineEntries({ symbols: [top, ...fallback.symbols], lines: fallback.lines }, 'src/store.ts').map((s) => [s.name, s.change]),
    [
      ['Store.flush', 'modified'],
      ['Store.added', 'added'],
      ['Store', 'modified'],
    ]
  );
});

void test('names are qualified by the definitions around them; tests by their describe blocks', () => {
  assert.equal(qualifiedSymbolName({ definition: def('method', 'flush', 2, 4), parents: [def('class', 'Store', 1, 8)] }), 'Store.flush');
  assert.equal(qualifiedSymbolName({ definition: def('function', 'merge', 1, 2), parents: [] }), 'merge');
  assert.equal(
    qualifiedSymbolName({ definition: def('test', 'joins names', 2, 4), parents: [def('test', 'resolvePaths', 1, 5)] }),
    'resolvePaths › joins names'
  );
});

void test('the section lists modified, then added, then removed, each in reading order, once per file and symbol', () => {
  const listing = outlineListing(hunks, { after, before });
  assert.ok(listing);
  const store = outlineEntries(listing, 'src/store.ts');
  const other = outlineEntries(listing, 'src/other.ts');
  const symbols = sectionSymbols([store, store, other]);
  assert.deepEqual(
    symbols.map((s) => [s.filePath, s.name, s.change]),
    [
      ['src/store.ts', 'Store.flush (store.ts)', 'modified'],
      ['src/other.ts', 'Store.flush (other.ts)', 'modified'],
      ['src/store.ts', 'Store.added (store.ts)', 'added'],
      ['src/other.ts', 'Store.added (other.ts)', 'added'],
      ['src/store.ts', 'legacy (store.ts)', 'removed'],
      ['src/other.ts', 'legacy (other.ts)', 'removed'],
    ]
  );
  assert.equal(symbolCounts(symbols), '2 modified, 2 added, 2 removed');
});

void test('a published outline is read only for its hunks and filter, and tells only its own lines', async () => {
  const listing = outlineListing(hunks, { after, before });
  assert.ok(listing);
  const filter = { whitespace: true, formatting: true, comments: false, imports: false };
  const signature = outlineSignature([storeHunk], filter);
  // Two reviews' sections share slide ids: their keys are scoped by review.
  const mine = 'review-a\u0000slide-1\u0000block',
    theirs = 'review-b\u0000slide-1\u0000block';
  let heard = 0,
    other = 0;
  const stop = onOutlines([mine], () => heard++);
  const stopOther = onOutlines([theirs], () => other++);
  const versionBefore = outlinesVersion([mine]);
  publishOutline(mine, undefined);
  assert.equal(peekOutline(mine, signature), undefined);
  publishOutline(mine, { signature, symbols: listing.symbols, lines: listing.lines });
  publishOutline(mine, { signature, symbols: listing.symbols, lines: listing.lines });
  await Promise.resolve();
  stop();
  stopOther();
  assert.equal(heard, 1);
  assert.equal(other, 0, 'a line hears of its own blocks only');
  assert.notEqual(outlinesVersion([mine]), versionBefore);
  assert.equal(peekOutline(theirs, signature), undefined);
  assert.equal(peekOutline(mine, signature)?.symbols, listing.symbols);
  assert.equal(peekOutline(mine, outlineSignature([{ ...storeHunk, content: ' other' }], filter)), undefined);
  // An outline made while the reader hid other quiet changes is not this one.
  assert.equal(peekOutline(mine, outlineSignature([storeHunk], { ...filter, comments: true })), undefined);
});

void test('names that read the same are told apart: by file, else by place', () => {
  const at = (filePath: string, name: string, n: number) => ({
    key: `${filePath}\u0000${name}#${n}`,
    filePath,
    change: 'modified' as const,
    name,
    goTo: { line: n, side: 'after' as const },
  });
  assert.deepEqual(
    sectionSymbols([[at('src/a/store.ts', 'flush', 1), at('src/b/queue.ts', 'flush', 2), at('src/a/store.ts', 'load', 3)]]).map((s) => s.name),
    ['flush (store.ts)', 'flush (queue.ts)', 'load']
  );
  assert.deepEqual(
    sectionSymbols([[at('src/store.ts', 'flush', 1), at('src/store.ts', 'flush', 2)]]).map((s) => s.name),
    ['flush', 'flush (2)']
  );
});

void test('a long list shows the first few and folds the rest, but never folds just one', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => i);
  assert.deepEqual(foldSymbols(items(3)), { shown: [0, 1, 2], rest: [] });
  assert.deepEqual(foldSymbols(items(7)), { shown: items(7), rest: [] });
  const folded = foldSymbols(items(40));
  assert.deepEqual([folded.shown.length, folded.rest.length, folded.rest[0]], [6, 34, 6]);
  assert.deepEqual(foldSymbols(items(4), 2), { shown: [0, 1], rest: [2, 3] });
});
