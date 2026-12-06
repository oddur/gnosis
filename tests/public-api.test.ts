import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import * as TreeSitter from 'web-tree-sitter';
import { createSyntaxEngine, syntaxLanguage } from '../lib/syntax-scope';
import { buildPlannerContext } from '../lib/context-builder';
import { completeOutline, explanationPublicApi, outlineFiles, readExplanationOutlines } from '../lib/explanation-outlines';
import type { PrMetadata } from '../lib/types';
import {
  briefingPublicApi,
  normalizePublicApi,
  patchTouchesPublicApi,
  publicApiFiles,
  publicApiFromOutlines,
  publicApiFromPatch,
  publicApiPromptSection,
  publicApiSummary,
  publicApiTitle,
  type PublicApiChange,
} from '../lib/public-api';

/** Public API changes (#397): each language's rules, from both versions of a small file, with the real parser. */
const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
const engine = createSyntaxEngine(TreeSitter, {
  runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
  grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
  tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
});

async function side(file: string, text: string) {
  const language = syntaxLanguage(file);
  assert.ok(language);
  return { text, definitions: (await engine.definitions(language, text)).definitions };
}
async function changes(file: string, before: string, after: string) {
  const result = publicApiFromOutlines(file, 'modified', await side(file, before), await side(file, after));
  assert.ok(result);
  assert.equal(result.partial, undefined, 'Both versions were compared');
  return result.changes;
}
/** `changed Store.save()` and the like, sorted, for readable assertions. */
const brief = (list: readonly PublicApiChange[]) => list.map((change) => `${change.change} ${change.name}`).sort();

void test('TypeScript: exported functions, classes, members and re-exports; private and unexported code is ignored', async () => {
  const before = `export interface Options {
  retries: number;
}
export class Store {
  private cache = new Map();
  save(order: Order): Promise<void> {
    return this.write(order);
  }
  private write(order: Order) {
    return Promise.resolve();
  }
  refund(order: Order) {}
}
function helper(a: number) {
  return a;
}
export function load(id: string) {
  return id;
}
export { a } from './a';
`;
  const after = `export interface Options {
  retries: number;
  timeoutMs?: number;
}
export class Store {
  private cache = new Map<string, Order>();
  save(order: Order, reason: string): Promise<void> {
    return this.write(order, reason);
  }
  private write(order: Order, reason: string) {
    return Promise.resolve();
  }
}
function helper(a: number, b: number) {
  return a + b;
}
export function load(
  id: string,
) {
  return id.trim();
}
export function remove(id: string) {}
export { a } from './a';
export * from './b';
`;
  assert.deepEqual(brief(await changes('src/store.ts', before, after)), [
    'added Options.timeoutMs',
    'added export * from \'./b\'',
    'added remove()',
    'changed Store.save()',
    'removed Store.refund()',
  ]);
  const save = (await changes('src/store.ts', before, after)).find((change) => change.name === 'Store.save()');
  assert.equal(save?.signature, 'save(order: Order, reason: string): Promise<void>');
  assert.equal(save.previous, 'save(order: Order): Promise<void>');
});

void test('TypeScript: a name exported by an export list counts; a body-only change does not', async () => {
  const before = 'function run(a: number) {\n  return a;\n}\nexport { run };\n';
  const after = 'function run(a: number, b = 2) {\n  return a * b;\n}\nexport { run };\n';
  assert.deepEqual(brief(await changes('lib/run.ts', before, after)), ['changed run()']);
  assert.deepEqual(await changes('lib/run.ts', before, before.replace('return a;', 'return a + 1;')), []);
});

void test('Rust: pub items and pub fields; pub(crate), private fields and trait impls are not public', async () => {
  const before = `pub struct Bridge {
    pub endpoint: String,
    retries: u32,
}
impl Bridge {
    pub fn refund(&self, order: u64) -> Result<(), Error> {
        Ok(())
    }
    fn backoff(&self) -> u32 { 1 }
}
impl Drop for Bridge {
    fn drop(&mut self) {}
}
pub(crate) fn internal(a: u32) {}
pub fn old() {}
`;
  const after = `pub struct Bridge {
    pub endpoint: String,
    pub timeout: Duration,
    retries: u64,
}
impl Bridge {
    pub fn refund(&self, order: u64, reason: &str) -> Result<(), Error> {
        Ok(())
    }
    fn backoff(&self, attempt: u32) -> u32 { attempt }
}
impl Drop for Bridge {
    fn drop(&mut self) { log(); }
}
pub(crate) fn internal(a: u64) {}
`;
  assert.deepEqual(brief(await changes('src/bridge.rs', before, after)), [
    'added Bridge.timeout',
    'changed Bridge.refund()',
    'removed old()',
  ]);
});

void test('Go: capitalised names, exported receivers and fields', async () => {
  const before = `package store

type Store struct {
\tName string
\tid   int
}

func (s *Store) Save(order Order) error {
\treturn nil
}

func (s *Store) flush() {}

func New() *Store { return &Store{} }

func helper(a int) int { return a }
`;
  const after = `package store

type Store struct {
\tName  string
\tOwner string
\tid    int64
}

func (s *Store) Save(ctx context.Context, order Order) error {
\treturn nil
}

func (s *Store) flush(force bool) {}

func helper(a, b int) int { return a + b }
`;
  assert.deepEqual(brief(await changes('store/store.go', before, after)), [
    'added Store.Owner',
    'changed Store.Save()',
    'removed New()',
  ]);
});

void test('Python: module-level names without an underscore, __all__, dunder methods', async () => {
  const before = `__all__ = ["Exporter", "_compat", "export_all"]

class Exporter:
    """Writes rows.

    Returns: nothing.
    """
    def __init__(self, path):
        self.path = path

    def export(self, rows):
        pass

    def _flush(self):
        pass

def _compat(a):
    pass

def _private(a):
    pass
`;
  const after = `__all__ = ["Exporter", "_compat", "export_all"]

class Exporter:
    """Writes rows.

    Returns: nothing.
    """
    def __init__(self, path, owner):
        self.path = path

    def export(self, rows, *, owner_id: int):
        pass

    def _flush(self, force=False):
        pass

def _compat(a, b):
    pass

def _private(a, b):
    pass

def export_all(rows):
    pass
`;
  assert.deepEqual(brief(await changes('app/exporter.py', before, after)), [
    'added export_all()',
    'changed Exporter.__init__()',
    'changed Exporter.export()',
    'changed _compat()',
  ]);
});

void test('Java: public and protected members of public types; package-private and private are ignored', async () => {
  const before = `public class Store {
    public int count;
    private int hidden;
    public void save(Order order) {
    }
    protected void flush() {
    }
    void pack() {
    }
}
class Internal {
    public void run() {
    }
}
`;
  const after = `public class Store {
    public long count;
    private long hidden;
    public void save(Order order, String reason) {
    }
    void pack(int level) {
    }
}
class Internal {
    public void run(int a) {
    }
}
`;
  assert.deepEqual(brief(await changes('src/Store.java', before, after)), [
    'changed Store.count',
    'changed Store.save()',
    'removed Store.flush()',
  ]);
});

void test('C#: public and protected; internal, private and private protected are ignored', async () => {
  const before = `namespace Shop;
public class OrderService
{
    public int Count { get; set; }
    public void Refund(Order order) { }
    protected internal void Audit() { }
    private protected void Trace() { }
    internal void Hidden() { }
}
public interface IRefunds
{
    void Refund(Order order);
}
`;
  const after = `namespace Shop;
public class OrderService
{
    public int Count { get; }
    public void Refund(Order order, string reason) { }
    protected internal void Audit(int level) { }
    private protected void Trace(int level) { }
    internal void Hidden(int level) { }
}
public interface IRefunds
{
    void Refund(Order order, string reason);
}
`;
  assert.deepEqual(brief(await changes('src/OrderService.cs', before, after)), [
    'changed IRefunds.Refund()',
    'changed OrderService.Audit()',
    'changed OrderService.Count',
    'changed OrderService.Refund()',
  ]);
});

void test('Added and deleted files list their public symbols; a modified file needs both sides', async () => {
  const text = 'export function a() {}\nfunction b() {}\n';
  assert.deepEqual(brief(publicApiFromOutlines('x.ts', 'added', undefined, await side('x.ts', text))?.changes ?? []), ['added a()']);
  assert.deepEqual(brief(publicApiFromOutlines('x.ts', 'removed', await side('x.ts', text), undefined)?.changes ?? []), ['removed a()']);
  assert.equal(publicApiFromOutlines('x.ts', 'modified', undefined, await side('x.ts', text)), undefined, 'Never compared from one side');
});

void test('An unsupported language gives nothing, not "no changes"', () => {
  assert.equal(publicApiFromOutlines('a.json', 'modified', { text: '{}', definitions: [] }, { text: '{}', definitions: [] }), undefined);
  assert.equal(publicApiFromPatch('styles.css', 'modified', '@@ -1 +1 @@\n-a {}\n+b {}'), undefined);
  assert.equal(patchTouchesPublicApi('README.md', '@@ -1 +1 @@\n-export function a() {}'), false);
});

void test('From the patch alone: declaration lines only, marked partial', () => {
  const patch = `@@ -1,6 +1,7 @@
-export function save(order: Order) {
+export function save(order: Order, reason: string) {
   return 1;
 }
-export function old() {}
+export function fresh() {}
+function local() {}
@@ -20,2 +21,2 @@ class Store {
-  private write(a) {}
+  private write(a, b) {}
`;
  const result = publicApiFromPatch('src/save.ts', 'modified', patch);
  assert.equal(result?.partial, true);
  assert.deepEqual(brief(result.changes), ['added fresh()', 'changed save()', 'removed old()']);
  assert.equal(patchTouchesPublicApi('src/save.ts', patch), true);
  assert.equal(patchTouchesPublicApi('src/save.ts', '@@ -1 +1 @@\n-const a = 1;\n+const a = 2;'), false);
  const rust = publicApiFromPatch('src/lib.rs', 'modified', '@@ -1 +1 @@\n-pub(crate) fn a() {}\n+pub(crate) fn a(b: u8) {}\n-pub fn c() {}\n+pub fn c(d: u8) {}');
  assert.deepEqual(brief(rust?.changes ?? []), ['changed c()']);
});

void test('Words for the header and the prompt', () => {
  const file = {
    path: 'src/store.ts',
    changes: [
      { change: 'changed', name: 'Store.save()', kind: 'method', signature: 'save(a, b)', previous: 'save(a)' },
      { change: 'added', name: 'load()', kind: 'function', signature: 'export function load()' },
    ] satisfies PublicApiChange[],
  };
  assert.match(publicApiTitle(file), /^Changed: Store\.save\(\)\nAdded: load\(\)\nCompared from both versions/);
  assert.match(publicApiTitle({ ...file, partial: true }), /Read from the diff only/);
  const section = publicApiPromptSection([file, { path: 'b.rs', changes: [] }]);
  assert.match(section, /^<public_api_changes>/);
  assert.match(section, /- src\/store\.ts: changed `save\(a, b\)` \(was `save\(a\)`\); added `export function load\(\)`/);
  assert.doesNotMatch(section, /b\.rs/, 'A file without changes is not listed');
  assert.match(publicApiPromptSection([{ ...file, partial: true }]), /\(from the diff only; partial\)/);
  assert.equal(publicApiPromptSection([{ path: 'b.rs', changes: [] }]), '', 'No block when nothing changed');
});

void test('An explanation reads both sides once, compares where it can, and falls back to the hunks as partial', async () => {
  const hunks = [
    { filePath: 'src/a.ts', fileStatus: 'modified' as const, hunkHeader: '@@ -1 +1 @@', content: '-export function a() {}\n+export function a(b: number) {}' },
    { filePath: 'src/b.ts', fileStatus: 'modified' as const, hunkHeader: '@@ -1 +1 @@', content: '-export function b() {}\n+export function b(c: number) {}' },
    { filePath: 'gen/c.ts', fileStatus: 'added' as const, hunkHeader: '@@ -0,0 +1 @@', content: '+export function c() {}' },
    { filePath: 'notes.md', fileStatus: 'modified' as const, hunkHeader: '@@ -1 +1 @@', content: '-a\n+b' },
  ];
  const asked: string[] = [];
  const outlines = await readExplanationOutlines(
    outlineFiles(hunks),
    { 'src/a.ts': 'export function a() {}\n' },
    { 'src/a.ts': 'export function a(b: number) {}\n', 'gen/c.ts': 'export function c() {}\n' },
    async (file, text) => {
      asked.push(file);
      const language = syntaxLanguage(file);
      return language ? (await engine.definitions(language, text)).definitions : undefined;
    },
    { skip: (file) => file.startsWith('gen/') }
  );
  assert.deepEqual(asked, ['src/a.ts', 'src/a.ts'], 'Generated files are skipped; a side without text is not parsed');
  assert.equal(completeOutline(outlines.get('src/a.ts')), true);
  assert.equal(completeOutline(outlines.get('src/b.ts')), false);
  const api = explanationPublicApi(hunks, outlines);
  assert.deepEqual(
    api.map((file) => [file.path, file.partial === true, brief(file.changes)]),
    [
      ['src/a.ts', false, ['changed a()']],
      ['src/b.ts', true, ['changed b()']],
      ['gen/c.ts', true, ['added c()']],
    ]
  );
  const pr = { title: 't', description: '', author: 'a', baseBranch: 'main' } as PrMetadata;
  const planner = buildPlannerContext(pr, [], '<hunk_index/>', '', null, undefined, [], api);
  assert.match(planner, /<public_api_changes>[\s\S]*src\/a\.ts: changed `export function a\(b: number\)`/);
  assert.match(planner, /src\/b\.ts \(from the diff only; partial\)/);
  assert.equal(buildPlannerContext(pr, [], 'x').includes('public_api'), false);
});

void test('A queue briefing lists API changes from patches, marked as read from the diff', () => {
  const evidence = briefingPublicApi([
    { filename: 'src/a.go', status: 'modified', patch: '@@ -1 +1 @@\n-func Save(a int) error {\n+func Save(ctx context.Context, a int) error {' },
    { filename: 'src/b.go', status: 'modified', patch: '@@ -1 +1 @@\n-func save() {\n+func save(a int) {' },
    { filename: 'README.md', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' },
  ]);
  assert.deepEqual(evidence.publicApiChanges, [
    'src/a.go: changed `func Save(ctx context.Context, a int) error` (was `func Save(a int) error`) (from the diff only)',
  ]);
  assert.deepEqual(briefingPublicApi([{ filename: 'x.css', status: 'modified', patch: '-a\n+b' }]), {});
  const files = publicApiFiles([
    { path: 'src/a.go', status: 'modified', patch: '-func Save() {\n+func Save(a int) {' },
    { path: 'b.css', status: 'modified' },
  ]);
  assert.deepEqual(files.map((one) => one.file.path), ['src/a.go']);
});

void test('Saved public API changes are checked when read', () => {
  assert.equal(normalizePublicApi('x'), undefined);
  assert.deepEqual(
    normalizePublicApi([
      { path: 'a.ts', changes: [{ change: 'changed', name: 'a()', kind: 'function', signature: 'a(b)', previous: 'a()' }, { change: 'odd', name: 'x' }], partial: true },
      { path: 'b.ts', changes: [] },
      null,
    ]),
    [{ path: 'a.ts', changes: [{ change: 'changed', name: 'a()', kind: 'function', signature: 'a(b)', previous: 'a()' }], partial: true }]
  );
});

void test('TypeScript type aliases: the whole type is the signature', async () => {
  const before = 'export type Options = {\n  a: string;\n  b?: number;\n};\ntype Local = { x: number };\nexport type Id = string;\n';
  const after = 'export type Options = {\n  a: string;\n  b: string;\n};\ntype Local = { x: string };\nexport type Id = string; // unchanged\n';
  const found = await changes('src/options.ts', before, after);
  assert.deepEqual(brief(found), ['changed type Options'], 'Unexported Local and an unchanged Id are not listed');
  assert.equal(found[0].signature, 'export type Options = { a: string; b: string; };');
});

void test('Python: a field keeps its type, and a one-line def leaves out its body', async () => {
  const before = 'class Config:\n    retries: int = 1\n    name = "a"\n\ndef ping(a): return a\n';
  const after = 'class Config:\n    retries: str = "1"\n    name = "b"\n\ndef ping(a): return a + 1\n';
  assert.deepEqual(brief(await changes('app/config.py', before, after)), ['changed Config.retries'], 'A new value or body is no API change');
  const typed = await changes('app/config.py', 'def ping(a): return a\n', 'def ping(a, b): return a\n');
  assert.equal(typed[0]?.signature, 'def ping(a, b)');
});

void test('Python __all__ decides what the module exports', async () => {
  const before = '__all__ = ["load", "save"]\n\ndef load(): pass\n\ndef save(): pass\n\ndef helper(): pass\n';
  const after = '__all__ = ["load"]\n\ndef load(): pass\n\ndef save(): pass\n';
  assert.deepEqual(brief(await changes('app/io.py', before, after)), ['removed save()'], 'save() left __all__; helper() was never exported');
});

void test('A global .d.ts: declared functions and classes are public', async () => {
  const before = 'declare function track(event: string): void;\ndeclare class Tracker {\n  flush(): void;\n}\n';
  const after = 'declare function track(event: string, data?: object): void;\ndeclare class Tracker {\n  flush(force: boolean): void;\n}\n';
  assert.deepEqual(brief(await changes('types/global.d.ts', before, after)), ['changed Tracker.flush()', 'changed track()']);
  assert.deepEqual(await changes('src/track.ts', before, after), [], 'In an ordinary module, `declare` alone is not exported');
});

void test('From the patch alone, a signature reflowed across lines is not reported as changed', () => {
  const reflowed = '@@ -1,2 +1,5 @@\n-export function save(order: Order, reason: string) {\n+export function save(\n+  order: Order,\n+  reason: string,\n+) {\n   return 1;';
  assert.deepEqual(publicApiFromPatch('src/save.ts', 'modified', reflowed)?.changes, []);
  const python = '@@ -1 +1,3 @@\n-def save(order, reason):\n+def save(\n+    order, reason\n+):';
  assert.deepEqual(publicApiFromPatch('app/save.py', 'modified', python)?.changes, []);
  const rust = '@@ -1 +1,3 @@\n-pub fn save(order: u64) {\n+pub fn save(\n+    order: u64,\n+) {';
  assert.deepEqual(publicApiFromPatch('src/save.rs', 'modified', rust)?.changes, []);
  const added = publicApiFromPatch('src/save.ts', 'modified', '@@ -0,0 +1,3 @@\n+export function fresh(\n+  a: number,\n+) {}');
  assert.deepEqual(brief(added?.changes ?? []), ['added fresh()'], 'A new declaration is still added');
});

void test('Outlines are read in parallel lanes, in file order, up to a limit', async () => {
  const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((path) => ({ path, status: 'added' as const }));
  const texts = Object.fromEntries(files.map(({ path }) => [path, 'export function f() {}\n']));
  const lanes = new Set<number>();
  let open = 0,
    most = 0;
  const outlines = await readExplanationOutlines(
    files,
    {},
    texts,
    async (_file, _text, lane) => {
      lanes.add(lane);
      most = Math.max(most, ++open);
      await Promise.resolve();
      open--;
      return [];
    },
    { concurrency: 2, limit: 3 }
  );
  assert.deepEqual([...outlines.keys()], ['a.ts', 'b.ts', 'c.ts'], 'The fourth file is past the limit');
  assert.deepEqual([...lanes].sort(), [0, 1]);
  assert.equal(most, 2, 'Two reads at a time');
});

void test('Screen reader words: a few changes by name, many as counts', () => {
  const change = (n: number) => ({ change: 'added' as const, name: `generated${n}()`, kind: 'function' as const, signature: `export function generated${n}()` });
  assert.equal(publicApiSummary({ path: 'a.ts', changes: [change(1)] }), 'added generated1()');
  const many = publicApiSummary({ path: 'a.ts', changes: Array.from({ length: 3000 }, (_, i) => change(i)), partial: true });
  assert.equal(many, '3000 added (read from the diff only)');
  assert.doesNotMatch(many, /generated2999/, 'Find in page must not find a new file’s names in its header');
});
