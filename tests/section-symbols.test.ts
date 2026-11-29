import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  foldSymbols,
  outlineDefinitions,
  qualifiedSymbolName,
  sectionFileSymbols,
  sectionSymbols,
  symbolCounts,
} from '../lib/section-symbols';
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
const hunk = (hunkHeader: string, lines: string[]): DiffHunk => ({
  filePath: 'src/store.ts',
  hunkHeader,
  content: lines.join('\n'),
  language: 'typescript',
  renderedHtml: '',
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
const storeHunk = hunk('@@ -1,8 +1,8 @@', [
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
]);
const before = [def('class', 'Store', 1, 5), def('method', 'flush', 2, 4), def('function', 'legacy', 6, 8)];
const after = [def('class', 'Store', 1, 8), def('method', 'flush', 2, 4), def('method', 'added', 5, 7)];

void test("a section's file lists the symbols its hunks change, with a new-side line to go to", () => {
  const symbols = sectionFileSymbols([storeHunk], 'modified', { after, before });
  assert.deepEqual(
    symbols?.map((s) => [s.id, s.change, s.goTo]),
    [
      ['class:Store>method:flush', 'modified', 3],
      ['class:Store>method:added', 'added', 5],
      ['function:legacy', 'removed', undefined],
    ]
  );
});

void test('a file that deletes lines waits for its old side; one without definitions adds nothing', () => {
  assert.equal(sectionFileSymbols([storeHunk], 'modified', { after }), undefined);
  assert.equal(sectionFileSymbols([storeHunk], 'modified', {}), undefined);
  assert.deepEqual(sectionFileSymbols([storeHunk], 'modified', { after: [], before: [] }), []);
  assert.deepEqual(sectionFileSymbols([], 'modified', { after, before }), []);
});

void test('an added file reads its new side only, and a deleted file its old side only', () => {
  const added = hunk('@@ -0,0 +1,3 @@', ['+export function make() {', '+  return 1;', '+}']);
  const made = [def('function', 'make', 1, 3)];
  assert.deepEqual(outlineDefinitions('added', { after: made }, false), { after: made, before: [] });
  assert.equal(outlineDefinitions('added', {}, false), undefined);
  assert.deepEqual(sectionFileSymbols([added], undefined, { after: made })?.map((s) => [s.id, s.change, s.goTo]), [
    ['function:make', 'added', 1],
  ]);
  const deleted = hunk('@@ -1,3 +0,0 @@', ['-export function make() {', '-  return 1;', '-}']);
  assert.deepEqual(sectionFileSymbols([deleted], 'deleted', { before: made })?.map((s) => [s.id, s.change]), [
    ['function:make', 'removed'],
  ]);
});

void test('names are qualified by the definitions around them; tests by their describe blocks', () => {
  assert.equal(qualifiedSymbolName({ definition: def('method', 'flush', 2, 4), parents: [def('class', 'Store', 1, 8)] }), 'Store.flush');
  assert.equal(qualifiedSymbolName({ definition: def('function', 'merge', 1, 2), parents: [] }), 'merge');
  assert.equal(
    qualifiedSymbolName({ definition: def('test', 'joins names', 2, 4), parents: [def('test', 'resolvePaths', 1, 5)] }),
    'resolvePaths › joins names'
  );
});

void test('the section lists added, then modified, then removed, each in reading order, once per file and symbol', () => {
  const store = sectionFileSymbols([storeHunk], 'modified', { after, before }) ?? [];
  const other = sectionFileSymbols([{ ...storeHunk, filePath: 'src/other.ts' }], 'modified', { after, before }) ?? [];
  const symbols = sectionSymbols([
    { filePath: 'src/store.ts', symbols: store },
    { filePath: 'src/store.ts', symbols: store },
    { filePath: 'src/other.ts', symbols: other },
  ]);
  assert.deepEqual(
    symbols.map((s) => [s.filePath, s.name, s.change, s.line]),
    [
      ['src/store.ts', 'Store.added', 'added', 5],
      ['src/other.ts', 'Store.added', 'added', 5],
      ['src/store.ts', 'Store.flush', 'modified', 3],
      ['src/other.ts', 'Store.flush', 'modified', 3],
      ['src/store.ts', 'legacy', 'removed', undefined],
      ['src/other.ts', 'legacy', 'removed', undefined],
    ]
  );
  assert.equal(symbols[0].spoken, 'function added in Store, added');
  assert.equal(symbolCounts(symbols), '2 added, 2 modified, 2 removed');
  assert.equal(symbolCounts(symbols.filter((s) => s.change === 'modified')), '2 modified');
});

void test('a long list shows the first few and folds the rest, but never folds just one', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => i);
  assert.deepEqual(foldSymbols(items(3)), { shown: [0, 1, 2], rest: [] });
  assert.deepEqual(foldSymbols(items(7)), { shown: items(7), rest: [] });
  const folded = foldSymbols(items(40));
  assert.deepEqual([folded.shown.length, folded.rest.length, folded.rest[0]], [6, 34, 6]);
  assert.deepEqual(foldSymbols(items(4), 2), { shown: [0, 1], rest: [2, 3] });
});
