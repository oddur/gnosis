import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitionOn, patchDefinitionId, patchDefinitions } from '../lib/patch-symbols';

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
    ['class:Store>method:reset@after:2']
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
  assert.deepEqual(defs(patch('@@ -1,2 +1,2 @@', ' public class A {', '-    public static final int LIMIT = 1;', '+    public static final int LIMIT = 2;'), 'A.java'), ['class:A>property:LIMIT@after:2']);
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
