import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withChatSymbols } from '../lib/chat-citations';
import { explanationSection } from '../lib/symbol-link-sections';
import { publishSymbolLinks, reviveSymbolLinks, symbolLinkFiles, symbolLinksVersion, withdrawSymbolLinks } from '../lib/symbol-link-store';
import type { ReviewGuide } from '../lib/types';
import type { ChangedSymbol } from '../lib/symbol-outline';
import type { DefinitionKind, SyntaxDefinition } from '../lib/syntax-scope';
import { coveringSection, createSymbolResolver, patchWords, symbolReference, type SymbolLinkFile } from '../lib/symbol-links';
import { symbolTree } from '../lib/tree-symbols';

/** Symbol links in review text (lib/symbol-links.ts): which inline code names link, and where to. */

const definition = (kind: DefinitionKind, name: string, start: number, end: number): SyntaxDefinition => ({
  kind,
  name,
  label: name,
  crumb: name,
  start,
  end,
  signatureEnd: start,
});
const symbol = (
  kind: DefinitionKind,
  name: string,
  start: number,
  end: number,
  parents: SyntaxDefinition[] = [],
  side: ChangedSymbol['side'] = 'after'
): ChangedSymbol => ({
  id: [...parents.map((p) => `${p.kind}:${p.name}`), `${kind}:${name}`].join('>'),
  change: 'modified',
  definition: definition(kind, name, start, end),
  side,
  parents,
  first: { side, line: start },
  added: 1,
  deleted: 0,
});
const file = (path: string, symbols: ChangedSymbol[], url = 'https://github.com/o/r/pull/1'): SymbolLinkFile => ({
  key: path,
  url,
  headSha: 'head-1',
  path,
  nodes: symbolTree(symbols),
});

const storeClass = definition('class', 'Store', 1, 20);
const store = file('src/store.ts', [symbol('method', 'flush', 5, 8, [storeClass]), symbol('function', 'load', 22, 25), symbol('function', 'added', 30, 34)]);
const queue = file('src/queue.ts', [symbol('function', 'load', 1, 4), symbol('method', 'drain', 10, 14, [definition('class', 'Queue', 8, 20)])]);
const links = createSymbolResolver([store, queue], true);

void test('a bare name links when exactly one changed definition has it, a method under its class too', () => {
  assert.deepEqual(links.resolve('added'), { key: 'src/store.ts', url: 'https://github.com/o/r/pull/1', path: 'src/store.ts', headSha: 'head-1', id: 'function:added', name: 'added', kind: 'function', side: 'after', start: 30, end: 34, signatureEnd: 30 });
  assert.equal(links.resolve('flush')?.id, 'class:Store>method:flush');
  assert.equal(links.resolve('drain')?.path, 'src/queue.ts');
  // Each target carries its definition's kind, for the link's glyph (components/SymbolLink.tsx).
  assert.equal(links.resolve('flush')?.kind, 'method');
  assert.equal(links.resolve('Queue.drain')?.kind, 'method');
});

void test('an ambiguous name stays text: fail closed', () => {
  assert.equal(links.resolve('load'), undefined, 'load is defined in store.ts and queue.ts');
  assert.equal(links.resolve('load()'), undefined);
});

void test('qualified forms narrow the definitions first', () => {
  assert.equal(links.resolve('Store.flush')?.id, 'class:Store>method:flush');
  assert.equal(links.resolve('Store#flush')?.id, 'class:Store>method:flush');
  assert.equal(links.resolve('Store::flush')?.id, 'class:Store>method:flush');
  assert.equal(links.resolve('Queue.flush'), undefined, 'flush is not under Queue');
  assert.equal(links.resolve('src/store.ts:load')?.path, 'src/store.ts');
  assert.equal(links.resolve('store.ts#load')?.path, 'src/store.ts');
  assert.equal(links.resolve('queue.ts:load()')?.path, 'src/queue.ts');
  assert.equal(links.resolve('store.ts#Store.flush')?.id, 'class:Store>method:flush');
  assert.equal(links.resolve('other.ts:load'), undefined, 'A file the PR does not change');
});

void test('call parentheses and generics are stripped', () => {
  assert.equal(links.resolve('flush()')?.id, 'class:Store>method:flush');
  assert.equal(links.resolve('added(rows, 2)')?.name, 'added');
  assert.equal(links.resolve('added<T>()')?.name, 'added');
  assert.equal(links.resolve('Store.flush<Map<string, number>>()')?.id, 'class:Store>method:flush');
  assert.deepEqual(symbolReference('load<T>(id)'), { name: 'load' });
  assert.deepEqual(symbolReference('src/a.ts:Store.flush'), { file: 'src/a.ts', owner: 'Store', name: 'flush' });
});

void test('unknown names, unchanged names and text that is no name stay plain', () => {
  assert.equal(links.resolve('missing'), undefined);
  assert.equal(links.resolve('Store'), undefined, 'The class is a context row: it did not change');
  assert.equal(links.resolve('const x = flush()'), undefined);
  assert.equal(links.resolve('flush() + 1'), undefined);
  assert.equal(links.resolve(''), undefined);
  assert.equal(createSymbolResolver([], true).resolve('flush'), undefined, 'No symbols known yet');
});

void test('a type and its impl in one file are one definition; moved-away copies are none', () => {
  const rust = file('src/bridge.rs', [symbol('struct' as DefinitionKind, 'Bridge', 1, 3), symbol('impl' as DefinitionKind, 'Bridge', 5, 9)]);
  assert.equal(createSymbolResolver([rust], true).resolve('Bridge')?.start, 1);
  const moved = file('src/old.ts', [symbol('function', 'parse', 1, 3)]);
  ((moved.nodes ?? [])[0] as { moveAway?: unknown }).moveAway = { key: 'src/new.ts', id: 'function:parse' };
  const target = file('src/new.ts', [symbol('function', 'parse', 1, 3)]);
  assert.equal(createSymbolResolver([moved, target], true).resolve('parse')?.path, 'src/new.ts', 'The old copy of a move does not make it ambiguous');
});

void test('the signature changes only with what resolves', () => {
  assert.equal(createSymbolResolver([store, queue], true).signature, links.signature);
  assert.notEqual(createSymbolResolver([store], true).signature, links.signature);
});

void test('an explanation section covers a symbol when one of its hunks overlaps it in its file', () => {
  const slides = [
    { slideNumber: 1, diffHunks: [{ filePath: 'src/queue.ts', hunkHeader: '@@ -1,3 +1,4 @@' }] },
    { slideNumber: 2, diffHunks: [{ filePath: 'src/store.ts', hunkHeader: '@@ -4,4 +6,4 @@' }] },
    { slideNumber: 3, diffHunks: [{ filePath: 'src/store.ts', hunkHeader: '@@ -1,2 +1,2 @@' }, { filePath: 'src/store.ts', hunkHeader: '@@ -5,3 +7,3 @@' }] },
  ];
  const flush = { side: 'after' as const, start: 5, end: 8 };
  const same = (path: string) => path === 'src/store.ts';
  assert.deepEqual(coveringSection(slides, flush, same), { section: 2, filePath: 'src/store.ts', line: 6 });
  assert.deepEqual(coveringSection(slides, flush, same, 3), { section: 3, filePath: 'src/store.ts', line: 7 }, 'The section being read wins');
  assert.equal(coveringSection(slides, { side: 'after', start: 30, end: 34 }, same), undefined, 'No section shows it');
  assert.equal(coveringSection(slides, { side: 'before', start: 9, end: 12 }, same), undefined, 'Old-side lines are read from the old range');
});

void test('chat answers: inline code that reads as a name becomes a symbol island, other code stays', () => {
  assert.equal(withChatSymbols('Call `flush()` first.'), 'Call :sym[flush()]{text="flush()"} first.');
  assert.equal(withChatSymbols('See `src/store.ts:load`.'), 'See :sym[src/store.ts:load]{text="src/store.ts:load"}.');
  assert.equal(withChatSymbols('Run `npm test -- --watch`.'), 'Run `npm test -- --watch`.');
  assert.equal(withChatSymbols('```ts\nflush();\n`x`\n```'), '```ts\nflush();\n`x`\n```', 'Fenced code is left alone');
  assert.equal(withChatSymbols('No code here.'), 'No code here.');
});

void test('fail closed while some changed files are not read: only a name with its one file links', () => {
  const paths = ['src/store.ts', 'src/queue.ts', 'src/unread.ts'];
  const partial = createSymbolResolver([store, queue], false, paths);
  assert.equal(partial.resolve('added'), undefined, 'A file not read yet could define added too');
  assert.equal(partial.resolve('Store.flush'), undefined, 'An owner does not say which file');
  assert.equal(partial.resolve('store.ts:added')?.id, 'function:added', 'A file and name are unique within that file');
  assert.equal(partial.resolve('store.ts:load')?.path, 'src/store.ts');
  assert.equal(partial.resolve('unread.ts:load'), undefined, 'The file it names is not read yet');
  assert.notEqual(partial.signature, links.signature, 'Becoming complete changes what resolves');
  // The path must name exactly one changed file of the PR, read or not.
  const twice = createSymbolResolver([store, queue], false, [...paths, 'lib/store.ts']);
  assert.equal(twice.resolve('store.ts:added'), undefined, 'store.ts names two changed files');
  assert.equal(twice.resolve('src/store.ts:added')?.id, 'function:added');
  assert.equal(createSymbolResolver([store, queue], false).resolve('store.ts:added'), undefined, 'Without the list of changed files');
});

void test('a side with no lines: nothing for an added or deleted file, its one line inside a file', () => {
  const same = (path: string) => path === 'src/store.ts';
  const added = [{ slideNumber: 1, diffHunks: [{ filePath: 'src/store.ts', hunkHeader: '@@ -0,0 +1,3 @@' }] }];
  assert.equal(coveringSection(added, { side: 'before', start: 1, end: 1 }, same), undefined, 'An added file has no old side');
  const deleted = [{ slideNumber: 1, diffHunks: [{ filePath: 'src/store.ts', hunkHeader: '@@ -1,3 +0,0 @@' }] }];
  assert.equal(coveringSection(deleted, { side: 'after', start: 1, end: 1 }, same), undefined, 'A deleted file has no new side');
  // A zero-context deletion inside a function that runs from line 5 to 12 on the new side: the hunk sits at line 9.
  const deletion = [{ slideNumber: 1, diffHunks: [{ filePath: 'src/store.ts', hunkHeader: '@@ -10,2 +9,0 @@' }] }];
  assert.deepEqual(coveringSection(deletion, { side: 'after', start: 5, end: 12 }, same), { section: 1, filePath: 'src/store.ts', line: 9 });
  assert.equal(coveringSection(deletion, { side: 'after', start: 20, end: 30 }, same), undefined, 'A function further on');
  const insertion = [{ slideNumber: 1, diffHunks: [{ filePath: 'src/store.ts', hunkHeader: '@@ -5,0 +6,2 @@' }] }];
  assert.deepEqual(coveringSection(insertion, { side: 'before', start: 3, end: 8 }, same), { section: 1, filePath: 'src/store.ts', line: 5 });
});

void test('an explanation of another head shows no section for a symbol: the link opens Changes', () => {
  const flush = links.resolve('flush');
  assert.ok(flush);
  const target = { ...flush, headSha: 'head-1' };
  const review = (headSha?: string) =>
    ({ headSha, slides: [{ id: 's1', slideNumber: 1, diffHunks: [{ filePath: 'src/store.ts', hunkHeader: '@@ -4,4 +4,4 @@' }] }] }) as unknown as ReviewGuide;
  assert.equal(explanationSection(review('head-1'), target)?.section, 1);
  assert.equal(explanationSection(review('head-0'), target), undefined, 'Written for an older head');
  assert.equal(explanationSection(review(undefined), target), undefined, 'A head it does not say');
});

void test("published files outlive the view's own cleanup until the scope withdraws them", () => {
  let watching = 0;
  publishSymbolLinks('scope-a', () => ({ files: [store], complete: true }), () => {
    watching++;
    return () => watching--;
  });
  assert.equal(symbolLinkFiles('scope-a').files.length, 1);
  assert.equal(watching, 1);
  // A view shown again publishes anew: the old watch stops.
  // The owner is what the view holds (its ref): revival goes through it, so a view that is gone keeps nothing here.
  const owner = { current: () => ({ files: [store, queue], complete: true }) };
  publishSymbolLinks(
    'scope-a',
    () => owner.current(),
    () => {
      watching++;
      return () => watching--;
    },
    owner
  );
  assert.equal(watching, 1);
  assert.equal(symbolLinkFiles('scope-a').files.length, 2);
  // Hidden (an app tab) and shown again: the scope revives what was published, with its watch.
  withdrawSymbolLinks('scope-a');
  assert.equal(symbolLinkFiles('scope-a').files.length, 0);
  assert.equal(watching, 0);
  reviveSymbolLinks('scope-a');
  assert.equal(symbolLinkFiles('scope-a').files.length, 2);
  assert.equal(watching, 1);
  assert.ok(symbolLinksVersion('scope-a') > 0);
  withdrawSymbolLinks('scope-a');
  assert.equal(watching, 0);
  assert.deepEqual(symbolLinkFiles('scope-a'), { files: [], complete: false });
});

void test('chat: spans are read by backtick runs; double-backtick, escaped and link-text spans stay code', () => {
  assert.equal(withChatSymbols('A ``flush`` call.'), 'A ``flush`` call.');
  assert.equal(withChatSymbols('A ``a `flush` b`` span.'), 'A ``a `flush` b`` span.', 'Backticks inside a longer run are its text');
  assert.equal(withChatSymbols('Not code: \\`flush\\`.'), 'Not code: \\`flush\\`.');
  assert.equal(withChatSymbols('See [`flush`](https://example.com).'), 'See [`flush`](https://example.com).');
  assert.equal(withChatSymbols('`a` and `b`'), ':sym[a]{text="a"} and :sym[b]{text="b"}');
  assert.equal(withChatSymbols('Open `flush'), 'Open `flush', 'An unclosed span stays as written');
  assert.equal(withChatSymbols('See [`flush`].\n\n[`flush`]: https://example.com'), 'See [`flush`].\n\n[`flush`]: https://example.com', 'A shortcut reference link');
  assert.equal(withChatSymbols('See [`flush`] here.'), 'See [:sym[flush]{text="flush"}] here.', 'Brackets with no definition are text');
  // A span that opens on one line of a paragraph and closes on the next: its text holds the line break, so it stays code.
  assert.equal(withChatSymbols('A `long\nspan` then `flush`.'), 'A `long\nspan` then :sym[flush]{text="flush"}.');
  assert.equal(withChatSymbols('Open ` here\n\n`flush` next'), 'Open ` here\n\n:sym[flush]{text="flush"} next', 'A paragraph ends an open run');
});

void test('a withdrawn scope with no listeners keeps no version', () => {
  publishSymbolLinks('scope-b', () => ({ files: [], complete: true }), () => () => {});
  assert.ok(symbolLinksVersion('scope-b') > 0);
  withdrawSymbolLinks('scope-b');
  assert.equal(symbolLinksVersion('scope-b'), 0);
});

void test('files not read yet: a bare name links when none of their patches could define it', () => {
  const unreadPatch = ['@@ -1,3 +1,3 @@ export function load() {', ' const rows = read();', '-return rows;', '+return rows.slice();'].join('\n');
  const words = patchWords([unreadPatch]);
  assert.ok(words.has('load') && words.has('export'), 'Every word of a hunk header');
  assert.ok(words.has('rows'), 'A local defined on a line');
  assert.ok(!words.has('slice') && !words.has('read'), 'Names only used do not count');
  const partial = createSymbolResolver([store, queue], false, ['src/store.ts', 'src/queue.ts', 'src/unread.ts'], words);
  assert.equal(partial.resolve('added')?.id, 'function:added', 'added appears nowhere in the unread patch');
  assert.equal(partial.resolve('Store.flush')?.id, 'class:Store>method:flush');
  const used = createSymbolResolver([store, queue], false, undefined, patchWords(['@@ -1 +1 @@\n-added();\n+added(1);']));
  assert.equal(used.resolve('added')?.id, 'function:added', 'The unread file only calls added');
  const defined = createSymbolResolver([store, queue], false, undefined, patchWords(['@@ -1 +1 @@\n-export function added() {\n+export function added(n) {']));
  assert.equal(defined.resolve('added'), undefined, 'The unread file defines added: it could be the one');
  const header = createSymbolResolver([store, queue], false, undefined, patchWords(['@@ -10,2 +10,2 @@ fn added() -> u8 {\n-    1\n+    2']));
  assert.equal(header.resolve('added'), undefined, 'A hunk header names the definition around the change');
  assert.equal(createSymbolResolver([store, queue], false, undefined, undefined).resolve('added'), undefined, 'A file with no patch: no bare name');
});

void test('the names a patch could define, in each language’s definition places', () => {
  const words = patchWords([
    [
      '@@ -1,9 +1,9 @@',
      '+pub async fn flush_all(&self) -> u8 {',
      '+impl<T> Store<T> for Queue {',
      '+  async drain(): Promise<void> {',
      '+  public override void Reset(int n) {',
      '+  pump = () => {',
      '+  limit: number;',
      '+const { left, right } = pair;',
      '+def settle(self,',
      '+func (r *Router) Route(w http.ResponseWriter) {',
      '+  if (ready(x)) {',
      '+  return compute(x);',
      '+  log.info(fmt(x));',
    ].join('\n'),
  ]);
  for (const name of ['flush_all', 'Store', 'Queue', 'drain', 'Reset', 'pump', 'limit', 'left', 'right', 'settle', 'Route'])
    assert.ok(words.has(name), `${name} is defined`);
  for (const name of ['ready', 'compute', 'info', 'fmt', 'if', 'x']) assert.ok(!words.has(name), `${name} is only used`);
});

void test('a source published without an owner is not kept once withdrawn', () => {
  publishSymbolLinks('scope-c', () => ({ files: [store], complete: true }), () => () => {});
  withdrawSymbolLinks('scope-c');
  reviveSymbolLinks('scope-c');
  assert.equal(symbolLinkFiles('scope-c').files.length, 0);
});
