import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  identifierAt,
  identifiersIn,
  resolvableIn,
  rustUses,
  importedModules,
  isCodeAt,
  nameBinding,
  resolveDiffIdentifier,
  selectedName,
  type DiffPlace,
} from '../lib/diff-symbol-jump';
import { createSymbolResolver, type SymbolLinkFile } from '../lib/symbol-links';
import { cachedPatchDefinitions, forgetPatchDefinitions, patchDefinitionUrls, patchDefinitions } from '../lib/patch-symbols';
import { diffOutline, diffOutlineUrls, forgetDiffOutlines, publishDiffOutline } from '../lib/diff-outlines';
import type { ChangedSymbol } from '../lib/symbol-outline';
import type { DefinitionKind, SyntaxDefinition } from '../lib/syntax-scope';
import { symbolTree } from '../lib/tree-symbols';

/** ⌘-click a name in a diff (lib/diff-symbol-jump.ts): which name is at the pointer, and which symbol it goes to. */

const at = (line: string, marker: string, shift = 0) => identifierAt(line, line.indexOf(marker) + shift);

void test('the identifier at a caret: the character after it, else the one before', () => {
  const line = '  return new Store().flush() + 1;';
  assert.deepEqual(at(line, 'flush'), { name: 'flush', start: 21, end: 26, qualified: true, qualifier: undefined });
  assert.equal(at(line, 'flush', 5)?.name, 'flush', 'At its end');
  assert.deepEqual(at(line, 'Store', 2), { name: 'Store', start: 13, end: 18, qualified: false });
  assert.equal(at(line, ' + 1', 1), undefined, 'An operator between spaces is no name');
  assert.equal(at(line, '1;'), undefined, 'A number is no name');
  assert.equal(identifierAt('x = 0x1f;', 6), undefined, 'Nor a hex literal');
});

void test('members are qualified, with the name written before them; generics and calls end a name', () => {
  assert.equal(at('obj?.flush();', 'flush')?.qualifier, 'obj');
  assert.equal(at('Store::load(id)', 'load')?.qualifier, 'Store');
  assert.equal(at('self->flush()', 'flush')?.qualifier, 'self');
  assert.equal(at('a.b().flush()', 'flush')?.qualifier, undefined, 'A call is no plain name');
  assert.equal(at('const s = load<Store>(id);', 'load')?.qualified, false);
  assert.equal(at('const s = load<Store>(id);', 'Store')?.name, 'Store');
  assert.equal(at('f(...rest)', 'rest')?.qualified, false, 'A spread is no member');
});

void test('names in strings and comments are not code', () => {
  assert.equal(at("log('flush failed', flush);", 'flush f'), undefined, 'In a string');
  assert.equal(at("log('flush failed', flush);", 'flush)')?.name, 'flush', 'After the string closes');
  assert.equal(at('const s = `call ${flush}`;', 'flush'), undefined, 'A template literal is a string, its holes too');
  assert.equal(at('flush(); // then flush again', 'flush again'), undefined, 'In a line comment');
  assert.equal(at('a(/* flush */ flush)', 'flush */'), undefined, 'In a block comment');
  assert.equal(at('a(/* flush */ flush)', 'flush)')?.name, 'flush', 'After the block comment');
  assert.equal(at('/* note */ flush();', 'flush(')?.name, 'flush', 'A line that opens with a closed block comment');
  assert.equal(at(' * Calls flush() first.', 'flush'), undefined, 'In a block comment carried over lines');
  assert.equal(at('*ptr = flush();', 'flush')?.name, 'flush', 'A dereference is not a comment');
  assert.equal(identifierAt('x = flush()  # flush it', 15, 'python'), undefined, 'A trailing # comment in Python');
  assert.equal(identifierAt('x = flush()  # flush it', 4, 'python')?.name, 'flush');
  assert.equal(identifierAt('let x = a.#flush;', 11), undefined, 'A private name is its class’s own');
  assert.equal(identifierAt('let x = a?.#flush();', 12), undefined);
  assert.equal(identifierAt('x = a // b  # flush', 18, 'python')?.name, undefined, 'Python has no // comments, but # is one');
  assert.equal(identifierAt('x = a // flush', 9, 'python')?.name, 'flush', 'Floor division in Python');
  const rust = "fn read<'a>(s: &'a str) -> Store { flush(s) }";
  assert.equal(identifierAt(rust, rust.indexOf('flush'), 'rust')?.name, 'flush', 'A Rust lifetime opens no string');
  assert.equal(identifierAt("let c = 'a'; flush()", 13, 'rust')?.name, 'flush', 'A Rust char literal closes');
  assert.equal(at("say(\"it's\", flush)", 'flush')?.name, 'flush', 'A quote inside another string does not open one');
  assert.equal(isCodeAt('a = "x\\"y" + flush', 14), true, 'An escaped quote does not close a string');
});

void test('a selection of one name, the space a double-click takes aside', () => {
  assert.deepEqual(selectedName('flush', 10), { start: 10, end: 15 });
  assert.deepEqual(selectedName('flush ', 10), { start: 10, end: 15 }, 'A trailing space');
  assert.deepEqual(selectedName(' flush', 9), { start: 10, end: 15 }, 'A leading space');
  assert.equal(selectedName('flush()', 10), undefined);
  assert.equal(selectedName('a b', 10), undefined);
});

void test('what binds a name besides its definition', () => {
  assert.deepEqual(nameBinding('function a(flush) {\n  flush();\n}', 'flush', 'typescript'), { kind: 'local' }, 'A parameter');
  assert.deepEqual(nameBinding('const flush = make();\nflush();', 'flush', 'typescript'), { kind: 'local' }, 'A local');
  assert.deepEqual(nameBinding('const { flush } = store;', 'flush', 'typescript'), { kind: 'local' }, 'Destructured');
  assert.deepEqual(nameBinding('items.map(flush => flush());', 'flush', 'typescript'), { kind: 'local' }, 'An arrow parameter');
  assert.deepEqual(nameBinding("import { a, flush } from './store';\nflush();", 'flush', 'typescript'), { kind: 'import', source: './store' });
  assert.deepEqual(nameBinding("import {\n  a,\n  flush,\n} from '../store.js';", 'flush', 'typescript'), { kind: 'import', source: '../store.js' }, 'Over lines');
  assert.deepEqual(nameBinding("import { drain as flush } from './store';", 'flush', 'typescript'), { kind: 'local' }, 'An alias is another name');
  assert.deepEqual(nameBinding("import flush from './store';", 'flush', 'typescript'), { kind: 'local' }, 'A default import');
  assert.deepEqual(nameBinding('def run(flush):\n    flush()', 'flush', 'python'), { kind: 'local' });
  assert.deepEqual(nameBinding('for flush in items:\n    flush()', 'flush', 'python'), { kind: 'local' });
  assert.deepEqual(nameBinding('from .store import (a, flush)\nflush()', 'flush', 'python'), { kind: 'import', source: '.store' });
  assert.deepEqual(nameBinding('flush, err := open()', 'flush', 'go'), { kind: 'local' });
  assert.deepEqual(nameBinding('const run = ({ flush }) => flush();', 'flush', 'typescript'), { kind: 'local' }, 'A destructured arrow parameter');
  assert.deepEqual(nameBinding('function Panel({ flush }: Props) {\n  flush();\n}', 'flush', 'tsx'), { kind: 'local' }, 'A destructured parameter');
  assert.deepEqual(nameBinding('function run(\n  a: number,\n  flush: () => void,\n): void {\n  flush();\n}', 'flush', 'typescript'), { kind: 'local' }, 'Parameters over lines');
  assert.deepEqual(nameBinding('def run(\n    a,\n    flush,\n):\n    flush()', 'flush', 'python'), { kind: 'local' }, 'Python parameters over lines');
  assert.deepEqual(nameBinding('fn run(\n    flush: F,\n) -> u8 {\n    flush()\n}', 'flush', 'rust'), { kind: 'local' }, 'Rust parameters over lines');
  assert.deepEqual(nameBinding('if let Some(flush) = handler {\n    flush();\n}', 'flush', 'rust'), { kind: 'local' }, 'if let');
  assert.deepEqual(nameBinding('while let Some((a, flush)) = it.next() {}', 'flush', 'rust'), { kind: 'local' }, 'while let with a tuple');
  assert.deepEqual(nameBinding('let (a, flush) = pair;', 'flush', 'rust'), { kind: 'local' }, 'A tuple pattern');
  assert.deepEqual(nameBinding('match x {\n    Some(flush) => flush(),\n}', 'flush', 'rust'), { kind: 'local' }, 'A match arm');
  assert.equal(nameBinding('if (flush) {\n  flush();\n}\nwhile (ready(flush)) {}', 'flush', 'typescript'), undefined, 'A condition binds nothing');
  assert.deepEqual(
    nameBinding("import { type SymbolLinkTarget } from '../lib/symbol-links';\n  open: (target: SymbolLinkTarget) => void;\nfunction go(t: SymbolLinkTarget, n = 1) {}", 'SymbolLinkTarget', 'tsx'),
    { kind: 'import', source: '../lib/symbol-links' },
    'A name in a parameter’s type binds nothing'
  );
  assert.deepEqual(nameBinding('func run(flush func()) {\n\tflush()\n}', 'flush', 'go'), { kind: 'local' }, 'A Go parameter, its type after it');
  assert.deepEqual(nameBinding('use crate::store::flush;', 'flush', 'rust'), { kind: 'import', source: 'crate::store' }, 'A Rust use');
  assert.deepEqual(
    nameBinding('use super::market_actions::{NO_SHIPPING_TIER, market_society, wallet_of};', 'market_society', 'rust'),
    { kind: 'import', source: 'super::market_actions' },
    'A Rust use group'
  );
  assert.deepEqual(nameBinding('use super::a::{\n    b::{c, flush},\n};', 'flush', 'rust'), { kind: 'import', source: 'super::a::b' }, 'Nested, over lines');
  assert.deepEqual(nameBinding('use super::a::{drain as flush};', 'flush', 'rust'), { kind: 'local' }, 'A Rust rename is another name');
  assert.equal(nameBinding('use super::a::{flush as f};', 'flush', 'rust'), undefined, 'Renamed away: flush itself is not bound');
  assert.deepEqual(nameBinding('import java.util.List;', 'List', 'java'), { kind: 'local' }, 'A Java import is not followed');
  assert.equal(nameBinding('store.flush();\nflush();\nrun(x, flush)', 'flush', 'typescript'), undefined, 'Calls and arguments bind nothing');
  assert.equal(nameBinding('const flush = () => 1;', 'flush', 'typescript', (line) => line === 1), undefined, 'Its own definition line does not count');
});

void test('the names a Rust use tree brings in', () => {
  assert.deepEqual(rustUses('super::a::{b, c as d, e::{self, f}, g::*}', []), [
    { module: ['super', 'a'], item: 'b', alias: undefined },
    { module: ['super', 'a'], item: 'c', alias: 'd' },
    { module: ['super', 'a'], item: 'e', alias: undefined },
    { module: ['super', 'a', 'e'], item: 'f', alias: undefined },
    { glob: true },
  ]);
});

void test('a Rust module path names files of the PR', () => {
  assert.deepEqual(importedModules('super::market_actions', 'src/market/market_orders.rs', 'rust'), { exact: ['src/market/market_actions', 'src/market/market_actions/mod'] });
  assert.deepEqual(importedModules('super::market_actions', 'src/market/mod.rs', 'rust'), { exact: ['src/market_actions', 'src/market_actions/mod'] }, 'From a mod.rs');
  assert.deepEqual(importedModules('self::util', 'src/market/orders.rs', 'rust'), { exact: ['src/market/orders/util', 'src/market/orders/util/mod'] });
  assert.deepEqual(importedModules('self::util', 'src/market/mod.rs', 'rust'), { exact: ['src/market/util', 'src/market/util/mod'] });
  assert.deepEqual(importedModules('crate::market::actions', 'crates/sim/src/a/b.rs', 'rust'), { exact: ['crates/sim/src/market/actions', 'crates/sim/src/market/actions/mod'] });
  assert.deepEqual(importedModules('super::super::x', 'src/a/b/c.rs', 'rust'), { exact: ['src/a/x', 'src/a/x/mod'] });
  assert.equal(importedModules('serde::de', 'src/a.rs', 'rust'), undefined, 'Another crate');
});

void test('an import source names files of the PR', () => {
  assert.deepEqual(importedModules('./store', 'src/a/b.ts', 'typescript'), { exact: ['src/a/store', 'src/a/store/index'] });
  assert.deepEqual(importedModules('../store.js', 'src/a/b.ts', 'typescript'), { exact: ['src/store', 'src/store/index'] });
  assert.equal(importedModules('lodash', 'src/a/b.ts', 'typescript'), undefined, 'A package is not followed');
  assert.equal(importedModules('../../../x', 'src/b.ts', 'typescript'), undefined, 'Out of the repository');
  assert.deepEqual(importedModules('.store', 'pkg/a.py', 'python'), { exact: ['pkg/store', 'pkg/store/__init__'] });
  assert.deepEqual(importedModules('..store', 'pkg/sub/a.py', 'python'), { exact: ['pkg/store', 'pkg/store/__init__'] });
  assert.equal(importedModules('pkg.store', 'x/a.py', 'python'), undefined, 'An absolute module could be any package');
});

// ── Resolving ──
const definition = (kind: DefinitionKind, name: string, start: number, end: number, signatureEnd = start): SyntaxDefinition => ({
  kind,
  name,
  label: name,
  crumb: name,
  start,
  end,
  signatureEnd,
});
const symbol = (def: SyntaxDefinition, parents: SyntaxDefinition[] = [], side: ChangedSymbol['side'] = 'after'): ChangedSymbol => ({
  id: [...parents.map((p) => `${p.kind}:${p.name}`), `${def.kind}:${def.name}`].join('>'),
  change: 'modified',
  definition: def,
  side,
  parents,
  first: { side, line: def.start },
  added: 1,
  deleted: 0,
});
const HEAD = 'head-1';
const URL_A = 'https://github.com/o/r/pull/1';
/** A file whose changed symbols are `changed`, defining `all` in `text` on its new side (and its old, if given). */
const file = (
  path: string,
  changed: ChangedSymbol[],
  all: SyntaxDefinition[],
  text: string,
  before?: { definitions: SyntaxDefinition[]; text: string }
): SymbolLinkFile => ({
  key: path,
  url: URL_A,
  headSha: HEAD,
  path,
  nodes: symbolTree(changed),
  outline: { after: { definitions: all, text }, before },
});

const storeClass = definition('class', 'Store', 1, 20);
const flushDef = definition('method', 'flush', 5, 8);
const store = file('src/store.ts', [symbol(flushDef, [storeClass])], [storeClass, flushDef, definition('function', 'helper', 22, 24)], 'export class Store {\n  flush() {}\n}');
const startDef = definition('function', 'start', 1, 3);
const stopDef = definition('function', 'stop', 10, 16, 12);
const tasks = file(
  'src/tasks.ts',
  [symbol(startDef), symbol(stopDef)],
  [startDef, stopDef],
  'export function start() {\n  return new Store().flush() + start();\n}\nstop();',
  { definitions: [definition('function', 'start', 1, 3), definition('function', 'stop', 10, 14, 11)], text: 'export function start() {}\nstop();' }
);
const dupStart = definition('function', 'start', 1, 3);
const dup = file('src/dup.ts', [symbol(dupStart)], [dupStart], 'export function start() {\n  return runner.start();\n}');
const loadA = definition('method', 'load', 2, 4);
const loadB = definition('method', 'load', 7, 9);
const queue = file(
  'src/queue.ts',
  [symbol(loadA, [definition('class', 'Disk', 1, 5)]), symbol(loadB, [definition('class', 'Net', 6, 10)])],
  [loadA, loadB],
  ''
);
const addedDef = definition('function', 'added', 30, 34);
const util = file('src/util.ts', [symbol(addedDef)], [addedDef], 'export function added() {}');
const caller = file('src/caller.ts', [], [], "import { added } from './util';\nadded();\nstart();");
const shadow = file('src/shadow.ts', [], [], 'function run(added) {\n  return added();\n}');
const bare = file('src/bare.ts', [], [], 'added();\nflush();');
const links = createSymbolResolver([store, tasks, dup, queue, util, caller, shadow, bare], true);
const go = (name: string, place: Partial<DiffPlace> & { path: string; line: number }, qualifier?: string, qualified = qualifier !== undefined) =>
  resolveDiffIdentifier(links, { name, qualified, qualifier }, { side: 'after', headSha: HEAD, ...place })?.id;

void test('a member goes to the one changed method of that name, its written owner first', () => {
  assert.equal(go('flush', { path: 'src/tasks.ts', line: 2 }, undefined, true), 'class:Store>method:flush', 'new Store().flush()');
  assert.equal(go('flush', { path: 'src/tasks.ts', line: 2 }, 'store'), 'class:Store>method:flush', 'A variable');
  assert.equal(go('load', { path: 'src/tasks.ts', line: 2 }, 'q'), undefined, 'Two methods: ambiguous');
  assert.equal(go('load', { path: 'src/tasks.ts', line: 2 }, 'Net'), 'class:Net>method:load', 'The written owner decides');
  assert.equal(go('flush', { path: 'src/tasks.ts', line: 2 }, 'Other'), undefined, 'An owner the PR does not change');
  assert.equal(go('added', { path: 'src/tasks.ts', line: 2 }, 'util'), undefined, 'A function is no member');
  assert.equal(go('start', { path: 'src/dup.ts', line: 2 }, 'runner'), undefined, 'A function is no member, even when unique by name');
});

void test('a bare name goes to its file’s own definition, never to a method in TypeScript', () => {
  assert.equal(go('start', { path: 'src/tasks.ts', line: 2 }), 'function:start', 'tasks.ts defines start once');
  assert.equal(go('start', { path: 'src/dup.ts', line: 2 }), 'function:start');
  assert.equal(go('flush', { path: 'src/bare.ts', line: 2 }), undefined, 'A bare name never names a method elsewhere');
  assert.equal(go('helper', { path: 'src/store.ts', line: 23 }), undefined, 'The file’s own unchanged definition');
});

void test('a bare name the file binds otherwise does not jump; an import from a PR file does', () => {
  assert.equal(go('added', { path: 'src/caller.ts', line: 2 }), 'function:added', 'Imported from ./util');
  assert.equal(go('added', { path: 'src/shadow.ts', line: 2 }), undefined, 'A parameter shadows it');
  assert.equal(go('added', { path: 'src/bare.ts', line: 1 }), 'function:added', 'Neither defined nor bound: the one in the PR');
  assert.equal(go('start', { path: 'src/caller.ts', line: 3 }), undefined, 'Two in the PR: ambiguous');
  const partial = createSymbolResolver([util, caller, bare], false, ['src/util.ts', 'src/caller.ts', 'src/bare.ts', 'src/unread.ts']);
  const place = (path: string, line: number): DiffPlace => ({ path, line, side: 'after', headSha: HEAD });
  assert.equal(resolveDiffIdentifier(partial, { name: 'added', qualified: false }, place('src/caller.ts', 2))?.id, 'function:added', 'An import needs only its file read');
  assert.equal(resolveDiffIdentifier(partial, { name: 'added', qualified: false }, place('src/bare.ts', 1)), undefined, 'A free name waits for every file');
  // Files not read, by the words of their patches: a name none of them holds links; one any of them holds does not.
  const paths = ['src/util.ts', 'src/bare.ts', 'src/store.ts', 'src/unread.ts'];
  const words = createSymbolResolver([util, bare, store], false, paths, new Set(['other', 'words']));
  assert.equal(resolveDiffIdentifier(words, { name: 'added', qualified: false }, place('src/bare.ts', 1))?.id, 'function:added', 'Not in an unread patch');
  assert.equal(resolveDiffIdentifier(words, { name: 'flush', qualified: true }, place('src/bare.ts', 2))?.id, 'class:Store>method:flush', 'A member too');
  const named = createSymbolResolver([util, bare, store], false, paths, new Set(['added', 'flush']));
  assert.equal(resolveDiffIdentifier(named, { name: 'added', qualified: false }, place('src/bare.ts', 1)), undefined, 'In an unread patch');
  assert.equal(resolveDiffIdentifier(named, { name: 'flush', qualified: true }, place('src/bare.ts', 2)), undefined, 'A member in an unread patch');
});

void test('Rust: a bare name used from a sibling module, and a removed line in a file read on its new side only', () => {
  const societyDef = definition('function', 'market_society', 3, 6);
  const sendDef = definition('method', 'send_to_market', 9, 12);
  const actions = file('src/market/market_actions.rs', [symbol(societyDef), symbol(sendDef, [definition('impl', 'Market', 8, 13)])], [societyDef, sendDef], 'pub fn market_society() {}');
  const orders = file(
    'src/market/market_orders.rs',
    [],
    [],
    'use super::market_actions::{NO_SHIPPING_TIER, market_society, wallet_of};\nfn run() {\n    market_society(acting);\n    self.send_to_market(x);\n}'
  );
  orders.removed = '    market_society(acting);\n    self.send_to_market(x);';
  const rust = createSymbolResolver([actions, orders], true);
  const at = (name: string, qualified: boolean, side: 'after' | 'before', text: string) =>
    resolveDiffIdentifier(rust, { name, qualified, qualifier: qualified ? 'self' : undefined }, { path: 'src/market/market_orders.rs', line: 3, side, headSha: HEAD, text })?.id;
  assert.equal(at('market_society', false, 'after', '    market_society(acting);'), 'function:market_society', 'Imported by use super::');
  assert.equal(at('send_to_market', true, 'after', '    self.send_to_market(x);'), 'impl:Market>method:send_to_market', 'A method of the impl in another file');
  assert.equal(at('send_to_market', true, 'before', '    self.send_to_market(x);'), 'impl:Market>method:send_to_market', 'The removed side alike');
  assert.equal(at('market_society', false, 'before', '    market_society(acting);'), 'function:market_society', 'A bare name on the removed side');
  // A local the patch removed shadows it there; a file whose removed lines are not known links no bare name there.
  const shadowed = createSymbolResolver([actions, { ...orders, removed: '    let market_society = pick();\n    market_society(acting);' }], true);
  const removedAt = (resolver: ReturnType<typeof createSymbolResolver>) =>
    resolveDiffIdentifier(resolver, { name: 'market_society', qualified: false }, { path: 'src/market/market_orders.rs', line: 3, side: 'before', headSha: HEAD, text: '    market_society(acting);' })?.id;
  assert.equal(removedAt(shadowed), undefined, 'A deleted local');
  assert.equal(removedAt(createSymbolResolver([actions, { ...orders, removed: undefined }], true)), undefined, 'Removed lines unknown');
  assert.equal(at('market_society', false, 'before', 'fn market_society() {'), undefined, 'A removed definition is not a use');
  assert.equal(at('market_society', false, 'before', undefined as unknown as string), undefined, 'No row text: no link');
});

void test('a removed line goes to its file’s definition, changed on the new side', () => {
  assert.equal(go('stop', { path: 'src/tasks.ts', line: 2, side: 'before' }), 'function:stop', 'stop is defined once on both sides');
});

void test('a stack’s member call stays in its PR', () => {
  const other = { ...util, key: 'b:src/m.ts', path: 'src/m.ts', url: 'https://github.com/o/r/pull/2', nodes: symbolTree([symbol(definition('method', 'drain', 2, 4), [definition('class', 'Pump', 1, 5)])]) };
  const stack = createSymbolResolver([tasks, other], true);
  const place: DiffPlace = { path: 'src/tasks.ts', url: URL_A, line: 2, side: 'after', headSha: HEAD };
  assert.equal(resolveDiffIdentifier(stack, { name: 'drain', qualified: true }, place), undefined, 'Another PR’s method');
});

void test('a push or a new outline makes another resolver', () => {
  const before = createSymbolResolver([tasks], true).signature;
  assert.notEqual(createSymbolResolver([{ ...tasks, headSha: 'head-2' }], true).signature, before, 'Another head');
  assert.notEqual(createSymbolResolver([{ ...tasks, outline: { ...tasks.outline } }], true).signature, before, 'Another outline');
  assert.equal(createSymbolResolver([tasks], true).signature, before, 'The same files');
});

void test('the line’s file must be known at the diff’s head, on the line’s side', () => {
  assert.equal(go('start', { path: 'src/tasks.ts', line: 2, headSha: 'other' }), undefined, 'Another head');
  assert.equal(go('start', { path: 'src/tasks.ts', line: 2, headSha: undefined }), undefined, 'No head');
  assert.equal(go('start', { path: 'src/missing.ts', line: 2 }), undefined, 'A file not read');
  assert.equal(go('start', { path: 'tasks.ts', line: 2 }), undefined, 'The exact path, not one it ends with');
  assert.equal(go('start', { path: 'src/dup.ts', line: 2, side: 'before' }), undefined, 'A side not read');
  assert.equal(go('start', { path: 'src/tasks.ts', line: 2, url: 'https://github.com/o/r/pull/2' }), undefined, 'Another PR of a stack');
});

void test('a name at its own definition does not link to itself, on either side', () => {
  assert.equal(go('start', { path: 'src/tasks.ts', line: 1 }), undefined, 'Its signature line');
  assert.equal(go('stop', { path: 'src/tasks.ts', line: 12 }), undefined, 'A signature over several lines');
  assert.equal(go('stop', { path: 'src/tasks.ts', line: 11, side: 'before' }), undefined, 'The old side’s signature');
  assert.equal(go('flush', { path: 'src/store.ts', line: 5 }, 'this'), undefined, 'A member at its own definition');
});

void test('every name of a line that is code, for ⌘ held', () => {
  assert.deepEqual(
    identifiersIn("  log('flush', store.flush(), 0x1f); // flush").map((one) => one.name),
    ['log', 'store', 'flush'],
    'Not in strings, comments or numbers'
  );
  assert.deepEqual(identifiersIn('a.#flush + b').map((one) => one.name), ['a', 'b'], 'Not a private name');
  assert.deepEqual(identifiersIn('x'.repeat(1_001)), [], 'A minified line is skipped');
});

void test('the names in a row that go somewhere, with where', () => {
  const row = (text: string, path: string, line: number) =>
    resolvableIn(links, text, { path, line, side: 'after', headSha: HEAD }).map((one) => [text.slice(one.start, one.end), one.target.id]);
  assert.deepEqual(row('  return new Store().flush() + start();', 'src/tasks.ts', 2), [
    ['flush', 'class:Store>method:flush'],
    ['start', 'function:start'],
  ]);
  assert.deepEqual(row('export function start() {', 'src/tasks.ts', 1), [], 'Not a name at its own definition');
  assert.deepEqual(row('  return added() + load();', 'src/shadow.ts', 2), [], 'Not a shadowed name, nor an ambiguous one');
  assert.deepEqual(resolvableIn(links, 'flush();', { path: 'src/tasks.ts', line: 2, side: 'after', headSha: 'other' }), [], 'Not at another head');
});

void test('an unnamed changed member blocks only what it could be: its own type, its own file', () => {
  const fromPatch = (path: string, rows: string[]): SymbolLinkFile => ({ key: path, url: URL_A, headSha: HEAD, path, definitions: patchDefinitions(rows.join('\n'), path) });
  const market = fromPatch('src/market.rs', ['@@ -1,4 +1,4 @@', ' impl Market {', '     pub fn send(&self) {', '-        1', '+        2']);
  // Broker's changed method sits far below its signature: the patch shows only `impl Broker {` in the header.
  const broker = fromPatch('src/broker.rs', ['@@ -40,3 +40,3 @@ impl Broker {', '         let x = 1;', '-        x', '+        x + 1']);
  const orders: SymbolLinkFile = {
    ...fromPatch('src/orders.rs', ['@@ -1,3 +1,3 @@', ' fn run(m: &Market) {', '-    m.send();', '+    m.send(); Market::send(m);', ' }']),
    outline: { after: { definitions: [definition('function', 'run', 1, 3)], text: 'fn run(m: &Market) {\n    m.send(); Market::send(m);\n}' } },
  };
  const at = (resolver: ReturnType<typeof createSymbolResolver>, qualifier: string) =>
    resolveDiffIdentifier(resolver, { name: 'send', qualified: true, qualifier }, { path: 'src/orders.rs', line: 2, side: 'after', headSha: HEAD, text: '    m.send(); Market::send(m);' })?.id;
  const known = createSymbolResolver([market, orders], true);
  assert.equal(at(known, 'm'), 'impl:Market>method:send', 'With every changed member named, the one send');
  const doubt = createSymbolResolver([market, broker, orders], true);
  assert.deepEqual(doubt.unknownMembers, [{ owner: 'Broker', path: 'src/broker.rs', url: URL_A }]);
  assert.equal(at(doubt, 'm'), 'impl:Market>method:send', 'Broker’s unnamed change, in another file, blocks nothing here');
  assert.equal(at(doubt, 'Market'), 'impl:Market>method:send', 'The owner written decides; Rust has no overloads');
  assert.equal(doubt.resolve('send')?.id, 'impl:Market>method:send', 'Text alike');
  // An unnamed change in market.rs itself, beside send: another send there is possible.
  const sameFile = fromPatch('src/market.rs', [
    '@@ -1,4 +1,4 @@', ' impl Market {', '     pub fn send(&self) {', '-        1', '+        2',
    '@@ -80,3 +80,3 @@ impl Market {', '         let y = 1;', '-        y', '+        y + 1',
  ]);
  const near = createSymbolResolver([sameFile, orders], true);
  assert.deepEqual(near.unknownMembers, [{ owner: 'Market', path: 'src/market.rs', url: URL_A }]);
  assert.equal(at(near, 'm'), undefined, 'A value’s send, with an unnamed change in its own file');
  assert.equal(near.resolve('send'), undefined, 'Text alike');
  assert.equal(at(near, 'Market'), 'impl:Market>method:send', 'Named by its owner, in a language without overloads');
  // `self.send()` inside `impl Market`: the row's own file says whose self it is.
  const inner: SymbolLinkFile = {
    ...fromPatch('src/market/more.rs', ['@@ -1,4 +1,4 @@', ' impl Market {', '     fn other(&self) {', '-        1;', '+        self.send();']),
    outline: { after: { definitions: [definition('impl', 'Market', 1, 6), definition('method', 'other', 2, 5)], text: 'impl Market {\n    fn other(&self) {\n        self.send();\n    }\n}' } },
  };
  const selfCall = (resolver: ReturnType<typeof createSymbolResolver>) =>
    resolveDiffIdentifier(resolver, { name: 'send', qualified: true, qualifier: 'self' }, { path: 'src/market/more.rs', line: 3, side: 'after', headSha: HEAD, text: '        self.send();' })?.id;
  assert.equal(selfCall(createSymbolResolver([market, broker, inner], true)), 'impl:Market>method:send', 'self is a Market');
  assert.equal(doubt.resolve('Market.send')?.id, 'impl:Market>method:send');
  const script = fromPatch('src/store.ts', ['@@ -40,3 +40,3 @@ export class Store {', '     const x = 1;', '-    return x;', '+    return x + 1;']);
  assert.equal(at(createSymbolResolver([market, script, orders], true), 'm'), 'impl:Market>method:send');
  // Where one type can overload a name, a known member of an owner with an unnamed one is in doubt.
  const flush = fromPatch('src/flush.ts', ['@@ -1,4 +1,4 @@', ' export class Store {', '   flush() {', '-    return 1;', '+    return 2;']);
  const overloads = createSymbolResolver([flush, script], true);
  assert.equal(overloads.resolve('Store.flush'), undefined, 'Store may have changed another flush');
});

void test('a C# PR shaped like a Unity animation change: every changed name links, and no unknown member', () => {
  // Synthetic patches in the shapes of a real five-file C# PR: members whose class line is far above the hunk, a hunk
  // header naming a nested struct that closed before it, a doc-comment-only change, a field with no value, a static
  // helper in a class named for its file.
  const fromPatch = (path: string, rows: string[]): SymbolLinkFile => ({ key: path, url: URL_A, headSha: HEAD, path, definitions: patchDefinitions(rows.join('\n'), path) });
  const animator = fromPatch('Runtime/SeedlingAnimator.cs', [
    '@@ -188,6 +188,8 @@ private struct AnimQueue {',
    ' ',
    '         public float ActionWeight => controller.ActionWeight;',
    ' ',
    '+        internal int ActionType => controller.ActionType;',
    '+',
    '         public SeedlingAnimator(Animator animator,',
    '                 Transform[] joints) {',
    '@@ -330,9 +332,13 @@ public void LoopState(in AnimatorState value, bool skipPrePhase = false) {',
    '             this.skipPrePhase = skipPrePhase;',
    '         }',
    ' ',
    '-        /// Sets the loop target.',
    '+        /// Sets the loop target without a pending single play.',
    '         public void LoopStateFallback(in AnimatorState value) {',
    '             targetLoopState = value;',
    '         }',
    ' ',
    '+        internal AnimationRange TaskVariationRange(in AnimatorState state) {',
    '+            return GetRange(animations, in state);',
    '+        }',
    '+',
    '         public void Refresh(float dT) {',
  ]);
  const utils = fromPatch('Runtime/Util/SeedlingAnimationUtils.cs', [
    '@@ -36,6 +36,13 @@ public static float ActionPhaseWeight(SeedlingAnimator animator) {',
    '             return Weight(animator);',
    '         }',
    ' ',
    '+        /// Whether the clip that plays now is one of the given state.',
    '+        public static bool PlaysClipOf(SeedlingAnimator animator, in AnimatorState state) {',
    '+            int actionType = animator.ActionType;',
    '+            return animator.TaskVariationRange(in state).Contains(actionType);',
    '+        }',
    '+',
    '         /// 0 to 1 through the pre phase.',
  ]);
  const behavior = fromPatch('Client/SeedlingVisualizerClientBehavior.cs', [
    '@@ -40,6 +40,7 @@ public sealed class SeedlingVisualizerClientBehavior : Behaviour {',
    '         private SeedlingAnimator animator;',
    '         private int lastAction;',
    '+        private bool stopAudioOnNextAction;',
    ' ',
    '         public void Init() {',
    '@@ -196,6 +197,20 @@ public void LoopAnimationState(in AnimatorState state) {',
    '             animator.LoopState(state);',
    '         }',
    ' ',
    '+        public void RetargetLoopAnimationState(in AnimatorState state) {',
    '+            if (SeedlingAnimationUtils.PlaysClipOf(animator, in state)) {',
    '+                animator.LoopStateFallback(state);',
    '+            }',
    '+        }',
    '+',
    '+        private void OnNewActionStarted() {',
    '+            stopAudioOnNextAction = false;',
    '+        }',
    '+',
  ]);
  const system = fromPatch('Client/SeedlingVisualizerClientSystem.cs', [
    // The header names the method around a body-only change, cut short as git cuts long headers.
    '@@ -584,6 +584,9 @@ public void OnCharacterAnimStateComponentUpdate(EntityContext ctx, CharacterAnimSt',
    '-                if (!itemOnly) {',
    '+                if (itemOnly) {',
    '+                    instance.behavior.RetargetLoopAnimationState(CreateAnimState(instance.animation));',
    '+                } else {',
  ]);
  const tests = fromPatch('Editor/Tests/SeedlingAnimationUtilsTests.cs', [
    '@@ -85,5 +89,14 @@ public void PhaseWeight_RampsIn() {',
    '+        private sealed class ChopRig : IDisposable {',
    '+            private readonly GameObject rig = new("rig");',
    '+            private readonly AnimationClip clip = new();',
    '+            public SeedlingAnimator Animator { get; }',
    '+            public ChopRig() {',
    '+                clip.SetCurve("", typeof(Transform), "x", null);',
    '+            }',
    '+        }',
  ]);
  const resolver = createSymbolResolver([animator, utils, behavior, system, tests], true);
  assert.deepEqual(resolver.unknownMembers, [], 'Nothing the patches show is an unnamed member');
  const text = Object.fromEntries(
    [
      'SeedlingAnimationUtils.PlaysClipOf',
      'PlaysClipOf',
      'RetargetLoopAnimationState',
      'TaskVariationRange',
      'LoopStateFallback',
      'OnNewActionStarted',
      'ActionType',
      'OnCharacterAnimStateComponentUpdate',
      'SeedlingVisualizerClientSystem.OnCharacterAnimStateComponentUpdate(ctx, state)',
      'Klang.Seed.Seedlings.SeedlingAnimator.ActionType',
    ].map(
      (name) => [name, resolver.resolve(name)?.path ?? null]
    )
  );
  assert.deepEqual(text, {
    'SeedlingAnimationUtils.PlaysClipOf': 'Runtime/Util/SeedlingAnimationUtils.cs',
    PlaysClipOf: 'Runtime/Util/SeedlingAnimationUtils.cs',
    RetargetLoopAnimationState: 'Client/SeedlingVisualizerClientBehavior.cs',
    TaskVariationRange: 'Runtime/SeedlingAnimator.cs',
    LoopStateFallback: 'Runtime/SeedlingAnimator.cs',
    OnNewActionStarted: 'Client/SeedlingVisualizerClientBehavior.cs',
    ActionType: 'Runtime/SeedlingAnimator.cs',
    OnCharacterAnimStateComponentUpdate: 'Client/SeedlingVisualizerClientSystem.cs',
    'SeedlingVisualizerClientSystem.OnCharacterAnimStateComponentUpdate(ctx, state)': 'Client/SeedlingVisualizerClientSystem.cs',
    'Klang.Seed.Seedlings.SeedlingAnimator.ActionType': 'Runtime/SeedlingAnimator.cs',
  });
  assert.equal(resolver.resolve('AnimQueue.ActionType'), undefined, 'A header naming a closed struct gives no owner');
  // In the diffs: member calls by value and by the type's file name.
  const row = (path: string, line: string) =>
    resolvableIn(resolver, line, { path, line: 590, side: 'after', headSha: HEAD }).map((one) => `${line.slice(one.start, one.end)}→${one.target.path.split('/').pop()}`);
  assert.deepEqual(row('Client/SeedlingVisualizerClientSystem.cs', '                    instance.behavior.RetargetLoopAnimationState(CreateAnimState(instance.animation));'), [
    'RetargetLoopAnimationState→SeedlingVisualizerClientBehavior.cs',
  ]);
  assert.deepEqual(row('Client/SeedlingVisualizerClientBehavior.cs', '            if (SeedlingAnimationUtils.PlaysClipOf(animator, in state)) {'), ['PlaysClipOf→SeedlingAnimationUtils.cs']);
  assert.deepEqual(row('Runtime/Util/SeedlingAnimationUtils.cs', '            return animator.TaskVariationRange(in state).Contains(actionType);'), ['TaskVariationRange→SeedlingAnimator.cs']);
  assert.deepEqual(row('Runtime/Util/SeedlingAnimationUtils.cs', '            int actionType = animator.ActionType;'), ['ActionType→SeedlingAnimator.cs']);
});

void test('what a name links to does not depend on which other files are open', () => {
  const fromPatch = (path: string, rows: string[]): SymbolLinkFile => ({ key: path, url: URL_A, headSha: HEAD, path, definitions: patchDefinitions(rows.join('\n'), path) });
  const a = fromPatch('src/a.ts', ['@@ -1,4 +1,7 @@', ' export class Box {', '   open() {', '-    return 1;', '+    return 2;', '   }', ' }', '+export function alpha() {', '+  return 1;', '+}']);
  const b = fromPatch('src/b.ts', ['@@ -1,2 +1,2 @@', '-export function beta() { return 1; }', '+export function beta() { return 2; }']);
  const cText = "import { beta } from './b';\nexport function gamma() {\n  return alpha() + new Box().open() + beta();\n}";
  const c: SymbolLinkFile = {
    ...fromPatch('src/c.ts', ['@@ -2,3 +2,3 @@', ' export function gamma() {', '-  return 0;', '+  return alpha() + new Box().open() + beta();', ' }']),
    outline: { after: { definitions: [definition('function', 'gamma', 2, 4)], text: cText } },
  };
  const opened = (one: SymbolLinkFile, list: SyntaxDefinition[]): SymbolLinkFile => ({ ...one, outline: { after: { definitions: list, text: `// ${one.path}` } } });
  const aOpen = opened(a, [definition('class', 'Box', 1, 5), definition('method', 'open', 2, 4), definition('function', 'alpha', 6, 8)]);
  const bOpen = opened(b, [definition('function', 'beta', 1, 1)]);
  const row = '  return alpha() + new Box().open() + beta();';
  const answers = [[a, b], [aOpen, b], [aOpen, bOpen]].map((others) => {
    const resolver = createSymbolResolver([...others, c], true);
    return {
      text: ['alpha', 'Box.open', 'beta', 'b.ts:beta', 'open'].map((name) => resolver.resolve(name)?.id ?? null),
      diff: resolvableIn(resolver, row, { path: 'src/c.ts', line: 3, side: 'after', headSha: HEAD }).map(
        (one) => `${row.slice(one.start, one.end)}→${one.target.path}:${one.target.id}:${one.target.start}`
      ),
    };
  });
  assert.deepEqual(answers[0], {
    text: ['function:alpha', 'class:Box>method:open', 'function:beta', 'function:beta', 'class:Box>method:open'],
    diff: ['alpha→src/a.ts:function:alpha:6', 'open→src/a.ts:class:Box>method:open:2', 'beta→src/b.ts:function:beta:1'],
  }, 'No other file open');
  assert.deepEqual(answers[1], answers[0], 'Some files open');
  assert.deepEqual(answers[2], answers[0], 'Every file open');
  // The row's own file outlined by the diff that shows it (an Explanation section, Changes never opened), not by
  // Changes: the same answers.
  const cAlone: SymbolLinkFile = { ...c, outline: undefined };
  const before = createSymbolResolver([a, b, cAlone], true);
  assert.deepEqual(resolvableIn(before, row, { path: 'src/c.ts', line: 3, side: 'after', headSha: HEAD }).map((one) => one.target.id), ['class:Box>method:open'], 'Without its outline, only the member call');
  publishDiffOutline(URL_A, 'src/c.ts', HEAD, { after: c.outline?.after?.definitions, afterText: cText });
  const fromDiff = createSymbolResolver([a, b, cAlone], true);
  assert.deepEqual(
    resolvableIn(fromDiff, row, { path: 'src/c.ts', line: 3, side: 'after', headSha: HEAD }).map((one) => `${row.slice(one.start, one.end)}→${one.target.path}:${one.target.id}:${one.target.start}`),
    answers[0].diff,
    'Outlined by its own diff'
  );
});

void test('a worktree file’s outline is its bytes’: an older text under the same head is not read', () => {
  const worktree = 'local:/repo#worktree';
  const definitions = [definition('function', 'gamma', 1, 3)];
  publishDiffOutline(worktree, 'src/c.ts', HEAD, { after: definitions, afterText: 'old text' }, 'blob-old');
  assert.equal(diffOutline(worktree, 'src/c.ts', HEAD, 'blob-new'), undefined, 'The edited file’s bytes have no outline yet');
  assert.equal(diffOutline(worktree, 'src/c.ts', HEAD, 'blob-old')?.after?.text, 'old text');
  publishDiffOutline(worktree, 'src/c.ts', HEAD, { after: definitions, afterText: 'new text' }, 'blob-new');
  assert.equal(diffOutline(worktree, 'src/c.ts', HEAD, 'blob-new')?.after?.text, 'new text');
  assert.equal(diffOutline(worktree, 'src/c.ts', HEAD, 'blob-old')?.after?.text, 'old text', 'Each text keeps its own');
});

void test('review round 2: self in a type that changed no such member, object keys, casts, a worktree edit', () => {
  // this.flush() in Panel, which defines its own unchanged flush, is not Store's flush.
  const fromPatch = (path: string, rows: string[]): SymbolLinkFile => ({ key: path, url: URL_A, headSha: HEAD, path, definitions: patchDefinitions(rows.join('\n'), path) });
  const store = fromPatch('src/store.ts', ['@@ -1,4 +1,4 @@', ' export class Store {', '   flush() {', '-    return 1;', '+    return 2;']);
  const panelText = 'export class Panel {\n  flush() {}\n  run() {\n    this.flush();\n  }\n}';
  const panel: SymbolLinkFile = {
    ...fromPatch('src/panel.ts', ['@@ -3,3 +3,3 @@', '   run() {', '-    go();', '+    this.flush();', '   }']),
    outline: { after: { definitions: [definition('class', 'Panel', 1, 6), definition('method', 'flush', 2, 2), definition('method', 'run', 3, 5)], text: panelText } },
  };
  const resolver = createSymbolResolver([store, panel], true);
  const self = resolveDiffIdentifier(resolver, { name: 'flush', qualified: true, qualifier: 'this' }, { path: 'src/panel.ts', line: 4, side: 'after', headSha: HEAD, text: '    this.flush();' });
  assert.equal(self, undefined, 'Panel’s own flush');
  assert.equal(
    resolveDiffIdentifier(resolver, { name: 'flush', qualified: true, qualifier: 'store' }, { path: 'src/panel.ts', line: 4, side: 'after', headSha: HEAD, text: '    store.flush();' })?.id,
    'class:Store>method:flush',
    'A value’s flush is still Store’s'
  );
  // Object keys and declared names are not uses.
  assert.equal(identifierAt('save({ flush: true });', 8), undefined, 'An object key');
  assert.equal(identifierAt('    flush: true,', 5), undefined, 'A key on its own line');
  assert.equal(identifierAt('save({ a: 1, flush: true });', 14), undefined, 'A later key');
  assert.equal(identifierAt('save({ a: flush });', 11)?.name, 'flush', 'A value');
  assert.equal(identifierAt('Store::flush()', 7)?.name, 'flush', 'A path, not a key');
  // A cast is no alias binding.
  assert.equal(nameBinding('const s = x as Store;\ns.flush();', 'Store', 'typescript'), undefined, 'A cast');
  assert.deepEqual(nameBinding("import { a as Store } from './a';", 'Store', 'typescript'), { kind: 'local' }, 'An import alias');
  assert.deepEqual(nameBinding('with open(p) as flush:\n    flush.read()', 'flush', 'python'), { kind: 'local' }, 'A with target');
  // A worktree edit that keeps every name and line still makes a new resolver.
  assert.notEqual(createSymbolResolver([{ ...store, blobSha: 'one' }], true).signature, createSymbolResolver([{ ...store, blobSha: 'two' }], true).signature);
});

void test('outlines and read patches leave with their PR', () => {
  const one = 'https://github.com/o/r/pull/71',
    two = 'https://github.com/o/r/pull/72';
  publishDiffOutline(one, 'a.ts', 'h', { after: [], afterText: 'text one' });
  publishDiffOutline(two, 'a.ts', 'h', { after: [], afterText: 'text two' });
  cachedPatchDefinitions(one, 'a.ts', '@@ -1 +1 @@\n-x\n+y', 'a.ts');
  cachedPatchDefinitions(two, 'a.ts', '@@ -1 +1 @@\n-x\n+z', 'a.ts');
  forgetDiffOutlines(new Set([one]));
  forgetPatchDefinitions(new Set([one]));
  assert.equal(diffOutline(one, 'a.ts', 'h'), undefined, 'The closed PR’s outline is gone');
  assert.equal(diffOutline(two, 'a.ts', 'h')?.after?.text, 'text two', 'Another PR keeps its own');
  assert.ok(!diffOutlineUrls().has(one) && diffOutlineUrls().has(two));
  assert.ok(!patchDefinitionUrls().has(one) && patchDefinitionUrls().has(two));
  forgetDiffOutlines(undefined);
  forgetPatchDefinitions(undefined);
  assert.equal(diffOutlineUrls().size, 0);
  assert.equal(patchDefinitionUrls().size, 0);
});
