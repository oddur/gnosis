import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identifierAt, isCodeAt, resolveDiffIdentifier } from '../lib/diff-symbol-jump';
import { createSymbolResolver, type SymbolLinkFile } from '../lib/symbol-links';
import type { ChangedSymbol } from '../lib/symbol-outline';
import type { DefinitionKind, SyntaxDefinition } from '../lib/syntax-scope';
import { symbolTree } from '../lib/tree-symbols';

/** ⌘-click a name in a diff (lib/diff-symbol-jump.ts): which name is at the pointer, and which symbol it goes to. */

const at = (line: string, marker: string, shift = 0) => identifierAt(line, line.indexOf(marker) + shift);

void test('the identifier at a caret: the character after it, else the one before', () => {
  const line = '  return new Store().flush() + 1;';
  assert.deepEqual(at(line, 'flush'), { name: 'flush', start: 21, end: 26, qualified: true });
  assert.deepEqual(at(line, 'flush', 5), { name: 'flush', start: 21, end: 26, qualified: true }, 'At its end');
  assert.deepEqual(at(line, 'Store', 2), { name: 'Store', start: 13, end: 18, qualified: false });
  assert.equal(at(line, ' + 1', 1), undefined, 'An operator between spaces is no name');
  assert.equal(at(line, '1;'), undefined, 'A number is no name');
  assert.equal(identifierAt('x = 0x1f;', 6), undefined, 'Nor a hex literal');
});

void test('members are qualified; generics and calls end a name; a spread is not a member', () => {
  assert.equal(at('obj?.flush();', 'flush')?.qualified, true);
  assert.equal(at('Store::load(id)', 'load')?.qualified, true);
  assert.equal(at('self->flush()', 'flush')?.qualified, true);
  assert.deepEqual(at('const s = load<Store>(id);', 'load'), { name: 'load', start: 10, end: 14, qualified: false });
  assert.equal(at('const s = load<Store>(id);', 'Store')?.name, 'Store');
  assert.equal(at('f(...rest)', 'rest')?.qualified, false);
  assert.equal(at('const $el = _private;', '$el')?.name, '$el');
});

void test('names in strings and comments are not code', () => {
  assert.equal(at("log('flush failed', flush);", "flush f"), undefined, 'In a string');
  assert.equal(at("log('flush failed', flush);", 'flush)')?.name, 'flush', 'After the string closes');
  assert.equal(at('const s = `call ${flush}`;', 'flush'), undefined, 'A template literal is a string, its holes too');
  assert.equal(at('flush(); // then flush again', 'flush again'), undefined, 'In a line comment');
  assert.equal(at('a(/* flush */ flush)', 'flush */'), undefined, 'In a block comment');
  assert.equal(at('a(/* flush */ flush)', 'flush)')?.name, 'flush', 'After the block comment');
  assert.equal(at(' * Calls flush() first.', 'flush'), undefined, 'In a block comment carried over lines');
  assert.equal(at('# flush the queue', 'flush'), undefined, 'In a # comment');
  assert.equal(at("say(\"it's\", flush)", 'flush')?.name, 'flush', 'A quote inside another string does not open one');
  assert.equal(isCodeAt('a = "x\\"y" + flush', 14), true, 'An escaped quote does not close a string');
});

const definition = (kind: DefinitionKind, name: string, start: number, end: number, signatureEnd = start): SyntaxDefinition => ({
  kind,
  name,
  label: name,
  crumb: name,
  start,
  end,
  signatureEnd,
});
const symbol = (kind: DefinitionKind, name: string, start: number, end: number, parents: SyntaxDefinition[] = [], signatureEnd = start): ChangedSymbol => ({
  id: [...parents.map((p) => `${p.kind}:${p.name}`), `${kind}:${name}`].join('>'),
  change: 'modified',
  definition: definition(kind, name, start, end, signatureEnd),
  side: 'after',
  parents,
  first: { side: 'after', line: start },
  added: 1,
  deleted: 0,
});
const file = (path: string, symbols: ChangedSymbol[]): SymbolLinkFile => ({
  key: path,
  url: 'https://github.com/o/r/pull/1',
  headSha: 'head-1',
  path,
  nodes: symbolTree(symbols),
});
// `start` is changed in tasks.ts and dup.ts; `flush` only in store.ts, inside an unchanged class; `load` in two classes of queue.ts.
const store = file('src/store.ts', [symbol('method', 'flush', 5, 8, [definition('class', 'Store', 1, 20)])]);
const tasks = file('src/tasks.ts', [symbol('function', 'start', 1, 3), symbol('function', 'stop', 10, 16, [], 12)]);
const dup = file('src/dup.ts', [symbol('function', 'start', 1, 3)]);
const queue = file('src/queue.ts', [
  symbol('method', 'load', 2, 4, [definition('class', 'Disk', 1, 5)]),
  symbol('method', 'load', 7, 9, [definition('class', 'Net', 6, 10)]),
]);
const links = createSymbolResolver([store, tasks, dup, queue], true);
const name = (text: string, qualified = false) => ({ name: text, qualified });

void test('an unqualified name goes to its own file’s one definition; otherwise it needs one across the PR', () => {
  assert.equal(resolveDiffIdentifier(links, name('start'), { path: 'src/tasks.ts', line: 20, side: 'after' })?.path, 'src/tasks.ts');
  assert.equal(resolveDiffIdentifier(links, name('start'), { path: 'src/dup.ts', line: 20, side: 'after' })?.path, 'src/dup.ts');
  assert.equal(resolveDiffIdentifier(links, name('start'), { path: 'src/other.ts', line: 2, side: 'after' }), undefined, 'Two across the PR: ambiguous');
  assert.equal(resolveDiffIdentifier(links, name('start', true), { path: 'src/tasks.ts', line: 20, side: 'after' }), undefined, 'A member call never takes the file’s own');
  assert.equal(resolveDiffIdentifier(links, name('flush', true), { path: 'src/tasks.ts', line: 2, side: 'after' })?.id, 'class:Store>method:flush', 'A member call with one definition');
  assert.equal(resolveDiffIdentifier(links, name('load'), { path: 'src/queue.ts', line: 20, side: 'after' }), undefined, 'Twice in its own file: ambiguous');
  assert.equal(resolveDiffIdentifier(links, name('Store'), { path: 'src/tasks.ts', line: 2, side: 'after' }), undefined, 'An unchanged class is no target');
  assert.equal(resolveDiffIdentifier(links, name('missing'), { path: 'src/tasks.ts', line: 2, side: 'after' }), undefined);
});

void test('the same-file reading needs the file itself, not one whose path ends like it', () => {
  const nested = file('lib/src/tasks.ts', [symbol('function', 'only', 1, 3)]);
  const resolver = createSymbolResolver([tasks, nested], true);
  const target = resolveDiffIdentifier(resolver, name('only'), { path: 'src/tasks.ts', line: 20, side: 'after' });
  assert.equal(target?.path, 'lib/src/tasks.ts', 'Found by the global rule, as the one definition in the PR');
  const partial = createSymbolResolver([tasks, nested], false, ['src/tasks.ts', 'lib/src/tasks.ts']);
  assert.equal(resolveDiffIdentifier(partial, name('only'), { path: 'src/tasks.ts', line: 20, side: 'after' }), undefined, 'Never as tasks.ts’s own');
  const unread = createSymbolResolver([tasks], false, ['src/tasks.ts', 'src/unread.ts']);
  assert.equal(resolveDiffIdentifier(unread, name('start'), { path: 'src/tasks.ts', line: 20, side: 'after' })?.path, 'src/tasks.ts', 'Its own file’s works before every file is read');
  assert.equal(resolveDiffIdentifier(unread, name('start'), { path: 'src/unread.ts', line: 2, side: 'after' }), undefined, 'Elsewhere it waits for every file');
});

void test('a name at its own definition does not link to itself', () => {
  assert.equal(resolveDiffIdentifier(links, name('start'), { path: 'src/tasks.ts', line: 1, side: 'after' }), undefined, 'Its signature line');
  assert.equal(resolveDiffIdentifier(links, name('stop'), { path: 'src/tasks.ts', line: 12, side: 'after' }), undefined, 'A signature over several lines');
  assert.equal(resolveDiffIdentifier(links, name('stop'), { path: 'src/tasks.ts', line: 14, side: 'after' })?.id, 'function:stop', 'A recursive call in its body links');
  assert.equal(resolveDiffIdentifier(links, name('start'), { path: 'src/tasks.ts', line: 1, side: 'before' })?.id, 'function:start', 'The other side’s line 1 is another line');
  assert.equal(resolveDiffIdentifier(links, name('flush', true), { path: 'src/store.ts', line: 5, side: 'after' }), undefined);
});
