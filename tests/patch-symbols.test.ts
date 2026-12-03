import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitionOn, patchDefinitionId, patchDefinitions } from '../lib/patch-symbols';
import { symbolLinkChangesOf, symbolLinkIndex } from '../lib/symbol-link-index';
import { compactInventory } from '../lib/inspection-limits';
import type { InspectionRevision, PrChanges } from '../lib/pr-changes';

/** The changed definitions a patch shows (lib/patch-symbols.ts): what symbol links resolve against, for every file. */

const defs = (patch: string, path: string) =>
  patchDefinitions(patch, path).map((one) => `${patchDefinitionId(one)}@${one.side}:${one.line}${one.approximate ? '~' : ''}`);
const patch = (header: string, ...rows: string[]) => [header, ...rows].join('\n');

void test('Rust: functions, methods of an impl, types, and the header around a body change', () => {
  assert.deepEqual(
    defs(
      patch(
        '@@ -10,8 +10,9 @@ impl Market {',
        '     pub fn send_to_market(&self, order: Order) {',
        '-        self.queue.push(order);',
        '+        self.queue.push_back(order);',
        '     }',
        '+',
        '+    pub(crate) async fn market_society(acting: &Actor) -> u8 {',
        '+        1',
        '+    }'
      ),
      'src/market/market_actions.rs'
    ),
    ['impl:Market>method:send_to_market@after:10', 'impl:Market>method:market_society@after:14']
  );
  assert.deepEqual(defs(patch('@@ -1,3 +1,3 @@', '-struct Order {', '+pub struct Order {', '     id: u32,'), 'src/a.rs'), ['struct:Order@after:1']);
  assert.deepEqual(
    defs(patch('@@ -3,2 +3,2 @@', ' impl<T: Clone> Display for Wrapper<T> {', '     fn fmt(&self) {', '-        1', '+        2'), 'src/w.rs'),
    ['impl:Wrapper>method:fmt@after:4'],
    'An impl of a trait for a type owns its methods'
  );
  assert.deepEqual(
    defs(patch('@@ -40,3 +40,3 @@ pub fn settle(market: &Market) -> u8 {', '     let x = 1;', '-    x + 1', '+    x + 2'), 'src/s.rs'),
    ['function:settle@after:40~'],
    'A body change under a function the header names: approximate'
  );
  assert.deepEqual(
    defs(patch('@@ -40,3 +40,3 @@ impl Market {', '         let x = 1;', '-        x + 1', '+        x + 2'), 'src/s.rs'),
    ['impl:Market>method:@after:40'],
    'Under a type the header names, some member changed, but which is not known: recorded as unknown'
  );
  assert.deepEqual(
    defs(patch('@@ -40,3 +40,4 @@ pub struct Order {', '     id: u32,', '+    note: String,', ' }'), 'src/o.rs'),
    ['struct:Order@after:40~'],
    'A data type the header names changed itself'
  );
});

void test('TypeScript: functions, classes and their methods, arrow constants', () => {
  assert.deepEqual(
    defs(
      patch(
        '@@ -1,9 +1,12 @@',
        ' export class Store {',
        '   items = 1;',
        '   flush() {',
        '-    return 1;',
        '+    return 2;',
        '   }',
        '+  async drain(n: number): Promise<void> {',
        '+  }',
        '+  pump = (x: number) => x;',
        ' }',
        '+export const load = async (id: string) => id;',
        '+export function added() {',
        '+  if (ready(x)) {',
        '+  }',
        '+}'
      ),
      'src/store.ts'
    ),
    ['class:Store>method:flush@after:3', 'class:Store>method:drain@after:6', 'class:Store>method:pump@after:8', 'function:load@after:10', 'function:added@after:11']
  );
  assert.deepEqual(defs(patch('@@ -1,2 +1,2 @@', '-const LIMIT = 1;', '+const LIMIT = 2;'), 'src/a.ts'), ['property:LIMIT@after:1'], 'A top-level constant');
  assert.deepEqual(defs(patch('@@ -5,2 +5,2 @@', '-  foo(bar);', '+  foo(baz);'), 'src/a.ts'), [], 'A call is no definition');
});

void test('Python, Go and Java', () => {
  assert.deepEqual(
    defs(patch('@@ -1,5 +1,5 @@', ' class Store:', '     def flush(self):', '-        return 1', '+        return 2', ' '), 'pkg/store.py'),
    ['class:Store>method:flush@after:2']
  );
  assert.deepEqual(
    defs(patch('@@ -1,4 +1,4 @@', ' func (s *Store) Flush() int {', '-\treturn 1', '+\treturn 2', ' }'), 'store.go'),
    ['struct:Store>method:Flush@after:1'],
    'A Go method belongs to its receiver'
  );
  assert.deepEqual(defs(patch('@@ -1,2 +1,2 @@', '-func Load() {}', '+func Load(n int) {}'), 'a.go'), ['function:Load@after:1']);
  assert.deepEqual(
    defs(
      patch('@@ -1,6 +1,6 @@', ' public class Store {', '     public void reset(int n) {', '-        n = 1;', '+        n = 2;', '     }', ' }'),
      'src/Store.java'
    ),
    ['class:Store>method:reset@after:2', 'class:Store@after:1~'],
    'In Java the type named for the file holds every change'
  );
  assert.equal(definitionOn('        return compute(x);', 'java'), undefined, 'A statement is no method');
});

void test('constants in each language, top level only', () => {
  assert.deepEqual(
    defs(
      patch(
        '@@ -1,9 +1,9 @@',
        '-export const SymbolLinkContext = createContext(undefined);',
        '+export const SymbolLinkContext = createContext<Scope | undefined>(undefined);',
        '+export const NO_SYMBOLS: SymbolResolver = { signature: \'\' };',
        ' export class Limits {',
        '+  static readonly MAX = 10;',
        ' }',
        ' function run() {',
        '-  const local = 1;',
        '+  const local = 2;',
        ' }'
      ),
      'src/a.ts'
    ),
    ['property:SymbolLinkContext@after:1', 'property:NO_SYMBOLS@after:2', 'class:Limits>property:MAX@after:4', 'function:run@after:6']
  );
  assert.deepEqual(defs(patch('@@ -1,2 +1,2 @@', '-pub const LIMIT: u32 = 1;', '+pub const LIMIT: u32 = 2;', ' static mut COUNT: u8 = 0;'), 'a.rs'), ['property:LIMIT@after:1']);
  assert.deepEqual(
    defs(patch('@@ -1,5 +1,5 @@', ' const (', '-\tLimit = 1', '+\tLimit = 2', ' \tOther = 3', ' )'), 'a.go'),
    ['property:Limit@after:2'],
    'A Go const block'
  );
  assert.deepEqual(defs(patch('@@ -3,2 +3,2 @@ const (', '-\tLimit = 1', '+\tLimit = 2'), 'a.go'), ['property:Limit@after:3'], 'A hunk inside a const block');
  assert.deepEqual(
    defs(patch('@@ -1,4 +1,4 @@', '-LIMIT = 1', '+LIMIT = 2', ' def run():', '-    count = 1', '+    count = 2'), 'a.py'),
    ['property:LIMIT@after:1', 'function:run@after:2'],
    'A Python module-level name, not a local'
  );
  assert.deepEqual(defs(patch('@@ -1,2 +1,2 @@', ' public class A {', '-    public static final int LIMIT = 1;', '+    public static final int LIMIT = 2;'), 'A.java'), ['class:A>property:LIMIT@after:2', 'class:A@after:1~']);
});

void test('a change in a method the patch does not name is an unknown member of its type', () => {
  const header = defs(patch('@@ -40,3 +40,3 @@ export class Store {', '     const x = 1;', '-    return x;', '+    return x + 1;'), 'a.ts');
  assert.deepEqual(header, ['class:Store>method:@after:40']);
  const context = defs(patch('@@ -1,5 +1,5 @@', ' impl Market {', '         let x = 1;', '-        x', '+        x + 1', '     }'), 'a.rs');
  assert.deepEqual(context, ['impl:Market>method:@after:1'], 'An impl the hunk shows');
  assert.deepEqual(
    defs(patch('@@ -1,4 +1,4 @@', ' import {', '-  a,', '+  b,', " } from './x';"), 'a.ts'),
    [],
    'At the top of a file every definition around a change shows: an import list hides no member'
  );
  assert.deepEqual(defs(patch('@@ -1,3 +1,3 @@ export class Store {', '-  // old note', '+  // new note'), 'a.ts'), [], 'A comment is not a member');
});

void test('C#: Allman braces, expression-bodied properties, static helpers, doc comments and attributes', () => {
  // Modelled on a Unity PR: a property added, a method changed under a brace on its own line, a static helper, and a
  // member whose doc comment alone changed.
  const animator = defs(
    patch(
      '@@ -10,14 +10,17 @@ namespace Seed.Seedling',
      '     internal sealed partial class SeedlingAnimator : MonoBehaviour',
      '     {',
      '         [SerializeField] private Animator animator;',
      '+        internal int ActionType => controller.ActionType;',
      '+        public bool IsLooping { get; private set; }',
      '         private protected void TaskVariationRange()',
      '         {',
      '-            var range = 1;',
      '+            var range = controller.Range;',
      '         }',
      '-        /// <summary>Falls back.</summary>',
      '+        /// <summary>Falls back to the idle loop.</summary>',
      '         internal LoopState LoopStateFallback',
      '         {',
      '             get { return LoopState.Idle; }',
      '         }',
      '+        public T Find<T>(int id) where T : Component',
      '+        {',
      '+        }'
    ),
    'Assets/Seedling/SeedlingAnimator.cs'
  );
  assert.deepEqual(animator, [
    'class:SeedlingAnimator>property:ActionType@after:13',
    'class:SeedlingAnimator>property:IsLooping@after:14',
    'class:SeedlingAnimator>method:TaskVariationRange@after:15',
    'class:SeedlingAnimator>property:LoopStateFallback@after:20',
    'class:SeedlingAnimator>method:Find@after:24',
    'class:SeedlingAnimator@after:10~',
  ]);
  assert.deepEqual(
    defs(
      patch('@@ -1,8 +1,8 @@', ' public static class SeedlingAnimationUtils', ' {', '     public static bool PlaysClipOf(Animator animator, string clip)', '     {', '-        return false;', '+        return animator.HasState(0, clip.GetHashCode());', '     }', ' }'),
      'Assets/Seedling/SeedlingAnimationUtils.cs'
    ),
    ['class:SeedlingAnimationUtils>method:PlaysClipOf@after:3', 'class:SeedlingAnimationUtils@after:1~']
  );
  assert.deepEqual(
    defs(patch('@@ -40,3 +40,3 @@ public class SeedlingVisualizerClientSystem', '         [Inject]', '-        /// <summary>Old.</summary>', '+        /// <summary>New.</summary>'), 'a.cs'),
    ['class:a@after:40~'],
    'A doc comment or attribute change makes no unknown member (only the type named for the file holds the change)'
  );
  assert.equal(definitionOn('            return controller.ActionType;', 'csharp'), undefined);
  assert.equal(definitionOn('            var f = () => 1;', 'csharp'), undefined);
});

void test('a definition changed on both sides is its new copy; a removed one stays on its old side', () => {
  assert.deepEqual(defs(patch('@@ -1,3 +1,3 @@', '-export function load(a) {', '+export function load(a, b) {', '   return a;'), 'a.ts'), ['function:load@after:1']);
  assert.deepEqual(defs(patch('@@ -5,3 +4,0 @@', '-export function gone() {', '-  return 0;', '-}'), 'a.ts'), ['function:gone@before:5']);
  assert.deepEqual(
    defs(patch('@@ -1,4 +1,3 @@', ' export function keep() {', '-  log();', '   return 1;', ' }'), 'a.ts'),
    ['function:keep@after:1'],
    'A body change on the old side only: the definition is still there'
  );
});

void test('a header definition gives way to the same one found exactly in another hunk', () => {
  const two = [
    '@@ -1,3 +1,3 @@',
    ' export function long() {',
    '-  a();',
    '+  b();',
    '@@ -40,3 +40,3 @@ export function long() {',
    '   c();',
    '-  d();',
    '+  e();',
  ].join('\n');
  assert.deepEqual(defs(two, 'a.ts'), ['function:long@after:1']);
});

void test('a local clone’s language-aware hunk headers name the method a plain diff cannot', () => {
  // A plain local diff names the last line that starts a line (`namespace …`); GitHub, and the clone's driver diff,
  // name the method around a body-only change.
  const plain = patch('@@ -584,3 +584,3 @@ namespace Seed.Client {', '                 var only = flags.Item;', '-                if (!only) {', '+                if (only) {');
  const path = 'Client/SeedlingVisualizerClientSystem.cs';
  assert.deepEqual(patchDefinitions(plain, path).map((one) => patchDefinitionId(one)), ['class:SeedlingVisualizerClientSystem']);
  assert.deepEqual(
    patchDefinitions(plain, path, ['        public void OnCharacterAnimStateComponentUpdate(EntityContext ctx, AnimState state)']).map(
      (one) => `${patchDefinitionId(one)}${one.approximate ? '~' : ''}`
    ),
    ['method:OnCharacterAnimStateComponentUpdate~', 'class:SeedlingVisualizerClientSystem~']
  );
});

void test('an inventory over its patch budget yields the same index as one under it', () => {
  const url = 'https://github.com/o/r/pull/1';
  // One patch past the per-file budget: its patch is dropped, its definitions kept.
  const padding = Array.from({ length: 4_000 }, (_, i) => `+    total += ${i}; // padding the patch past its budget`);
  const big = ['@@ -1,2 +1,4005 @@', ' export class Store {', '   flush() {', ...padding, '+  }', '+  drain() {', '-  }'].join('\n');
  const small = '@@ -1,1 +1,1 @@\n-export function alpha() {}\n+export function alpha(n) {}';
  const files: PrChanges['files'] = [
    { path: 'src/store.ts', status: 'modified', additions: 4003, deletions: 1, changeId: 'big', patch: big },
    { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, changeId: 'small', patch: small },
  ];
  const snapshot = { version: 1, url, metadata: { headSha: 'h1', baseSha: 'b1' }, comparisonBase: 'b1', fetchedAt: 0, files } as unknown as PrChanges;
  const compacted = compactInventory(snapshot);
  assert.equal(compacted.patchesDeferred, true);
  assert.equal(compacted.files[0].patch, undefined, 'The big patch is dropped');
  const index = (one: PrChanges) =>
    symbolLinkIndex({ snapshots: [one], missing: false, stack: false, urls: [url] }, { files: [], complete: false });
  const strip = (built: ReturnType<typeof index>) => ({ complete: built.complete, files: built.files.map((file) => ({ path: file.path, definitions: file.definitions })) });
  assert.deepEqual(strip(index(compacted)), strip(index(snapshot)));
  assert.deepEqual(index(compacted).files[0].definitions?.map((one) => patchDefinitionId(one)), ['class:Store>method:flush', 'class:Store>method:drain']);
});

void test('a dropped patch that defines nothing still counts as read', () => {
  const url = 'https://github.com/o/r/pull/1';
  const imports = ['@@ -1,1 +1,4001 @@', ...Array.from({ length: 4_000 }, (_, i) => `+import { name${i} } from './module${i}';`), ' '].join('\n');
  const snapshot = {
    version: 1,
    url,
    metadata: { headSha: 'h1', baseSha: 'b1' },
    comparisonBase: 'b1',
    fetchedAt: 0,
    files: [{ path: 'src/barrel.ts', status: 'modified', additions: 4000, deletions: 0, changeId: 'imports', patch: imports }],
  } as unknown as PrChanges;
  const compacted = compactInventory(snapshot);
  assert.equal(compacted.files[0].patch, undefined);
  assert.deepEqual(compacted.files[0].symbols, []);
  const index = symbolLinkIndex({ snapshots: [compacted], missing: false, stack: false, urls: [url] }, { files: [], complete: false });
  assert.equal(index.complete, true, 'The index stays complete');
  const commit = compactInventory({ ...snapshot, comparison: {} } as unknown as PrChanges);
  assert.equal(commit.files[0].symbols, undefined, 'A commit’s comparison keeps no summary');
});

void test('the index a PR view builds from its file lists, before Changes ever opens', () => {
  const url = 'https://github.com/o/r/pull/1';
  const snapshot = (files: PrChanges['files']) => ({ url, metadata: { headSha: 'h1', baseSha: 'b1' }, files }) as unknown as PrChanges;
  const changes = (files: PrChanges['files'], missing = false) => ({ snapshots: [snapshot(files)], missing, stack: false, urls: [url] });
  const patched = { path: 'src/a.ts', status: 'modified' as const, additions: 1, deletions: 1, changeId: 'a', patch: '@@ -1,1 +1,1 @@\n-export function alpha() {}\n+export function alpha(n) {}' };
  const empty = { files: [], complete: false };
  const index = symbolLinkIndex(changes([patched]), empty);
  assert.equal(index.complete, true);
  assert.deepEqual(index.files.map((file) => [file.key, file.definitions?.map((one) => one.name)]), [['src/a.ts', ['alpha']]]);
  assert.equal(symbolLinkIndex({ snapshots: [], missing: true, stack: false, urls: [url] }, empty).complete, false, 'A list not loaded yet');
  const unpatched = { path: 'src/big.ts', status: 'modified' as const, additions: 900, deletions: 0, changeId: 'b' };
  assert.equal(symbolLinkIndex(changes([patched, unpatched]), empty).complete, false, 'A file with no patch, not read');
  const deleted = { path: 'src/old.ts', status: 'deleted' as const, additions: 0, deletions: 3, changeId: 'c' };
  assert.equal(symbolLinkIndex(changes([patched, deleted]), empty).complete, true, 'A deleted file without a patch');
  const outline = { after: { definitions: [], text: '' } };
  const published = { files: [{ key: 'src/a.ts', url, path: 'src/a.ts', headSha: 'h1', outline }], complete: true };
  assert.equal(symbolLinkIndex(changes([patched]), published).files[0].outline, outline, 'Changes adds the outline');
});

void test('symbolLinkChangesOf keeps the same object while the lists hold, so a read of another PR renders nothing', () => {
  const a = { url: 'https://github.com/o/r/pull/1', baseSha: 'b1', headSha: 'h1' } as InspectionRevision;
  const b = { url: 'https://github.com/o/r/pull/2', baseSha: 'b2', headSha: 'h2' } as InspectionRevision;
  const listA = { url: a.url } as PrChanges;
  const listB = { url: b.url } as PrChanges;
  const lists = new Map<string, PrChanges>([[a.url, listA]]);
  const of = (member: InspectionRevision) => lists.get(member.url);
  const first = symbolLinkChangesOf(undefined, [a, b], true, of);
  assert.deepEqual(first, { snapshots: [listA], missing: true, stack: true, urls: [a.url, b.url] });
  // The cache moved for another PR: same lists, same object.
  assert.equal(symbolLinkChangesOf(first, [a, b], true, of), first);
  // A member's list landed, the stack flag or the members changed: a new object.
  lists.set(b.url, listB);
  const second = symbolLinkChangesOf(first, [a, b], true, of);
  assert.notEqual(second, first);
  assert.deepEqual(second, { snapshots: [listA, listB], missing: false, stack: true, urls: [a.url, b.url] });
  assert.equal(symbolLinkChangesOf(second, [a, b], true, of), second);
  assert.notEqual(symbolLinkChangesOf(second, [a, b], false, of), second);
  assert.notEqual(symbolLinkChangesOf(second, [b, a], true, of), second);
  // A list replaced by a newer read of the same PR is a new object too.
  lists.set(a.url, { url: a.url } as PrChanges);
  assert.notEqual(symbolLinkChangesOf(second, [a, b], true, of), second);
});
