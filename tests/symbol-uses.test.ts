import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SYMBOL_USES, clearSymbolUses, highlightsSupported, paintSymbolUses, symbolUseKey, symbolUses, type SymbolUse } from '../lib/symbol-uses';

/** Rows of names, each a symbol key; a range is the name's own label, so the result reads as the names it tints. */
const rows = (...names: string[][]) => names;
const namesOf = (asked: number[]) => (row: string[]) => {
  asked.push(1);
  return row.map((key, i): SymbolUse => ({ key, range: () => `${key}#${i}` as unknown as Range }));
};

void test('a hovered symbol tints every name in the rows that goes to it, in order', () => {
  const asked: number[] = [];
  assert.deepEqual(symbolUses(rows(['a', 'b'], ['b'], ['c', 'b', 'a']), namesOf(asked), 'b'), ['b#1', 'b#0', 'b#1']);
  assert.deepEqual(symbolUses(rows(['a']), namesOf([]), 'z'), []);
});

void test('it stops at the limit and asks for no more rows', () => {
  const asked: number[] = [];
  const many = Array.from({ length: 1000 }, () => ['x', 'x']);
  assert.equal(symbolUses(many, namesOf(asked), 'x').length, MAX_SYMBOL_USES);
  assert.equal(asked.length, MAX_SYMBOL_USES / 2);
  assert.equal(symbolUses(many, namesOf([]), 'x', 3).length, 3);
});

void test("a name whose range can't be made is skipped", () => {
  const uses = symbolUses([[{ key: 'a', range: () => undefined }, { key: 'a', range: () => 'kept' as unknown as Range }]], (row) => row, 'a');
  assert.deepEqual(uses, ['kept']);
});

void test("a symbol's key tells the same name in another PR or file apart", () => {
  const one = { url: 'https://github.com/o/r/pull/1', path: 'a.ts', id: 'function:run' };
  assert.notEqual(symbolUseKey(one), symbolUseKey({ ...one, path: 'b.ts' }));
  assert.notEqual(symbolUseKey(one), symbolUseKey({ ...one, url: 'https://github.com/o/r/pull/2' }));
  assert.equal(symbolUseKey(one), symbolUseKey({ ...one }));
});

void test('without CSS highlights (older Firefox and Safari), painting and clearing do nothing and never throw', () => {
  // Node has neither `Highlight` nor `CSS.highlights`, as those browsers do not.
  assert.equal(highlightsSupported(), false);
  const owner = {};
  assert.doesNotThrow(() => paintSymbolUses(owner, [{} as Range]));
  assert.doesNotThrow(() => paintSymbolUses(owner, []));
  assert.doesNotThrow(() => clearSymbolUses(owner));
});
