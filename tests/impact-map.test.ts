import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AffectedSymbol } from '../lib/explanation-context';
import { buildGroundingMaterial, checkGrounding } from '../lib/explanation-grounding';
import { cloneImpactLookups, innermostName } from '../lib/impact-lookups';
import {
  changedKeys,
  collectImpact,
  graphCallers,
  IMPACT_CAPS,
  impactEntry,
  impactLines,
  impactPatterns,
  impactPromptSection,
  impactTargets,
  implementerName,
  memoryImpactLookups,
  topicImpactSection,
  topicImpactSignals,
  IMPACT_WRITER_DIRECTIVE,
  WRITER_IMPACT_LINES,
  writerImpactSection,
  type ImpactLookups,
  type ImpactMap,
  type ImpactSite,
  type ImpactTarget,
} from '../lib/impact-map';
import { ResearchToolError } from '../lib/research-tools';
import type { SyntaxDefinition } from '../lib/syntax-scope';

// The impact map (lib/impact-map.ts) is pure but for its injected lookups: these tests give it fakes, and files in
// memory. No model, no clone.

const symbol = (over: Partial<AffectedSymbol> & Pick<AffectedSymbol, 'name'>): AffectedSymbol => ({
  path: 'src/money/parse.ts',
  kind: 'function',
  change: 'modified',
  side: 'after',
  start: 3,
  end: 9,
  cite: over.name,
  ...over,
});

const HUNK = {
  filePath: 'src/money/parse.ts',
  hunkHeader: '@@ -3,5 +3,7 @@',
  content: [
    ' export function parseAmount(input: string): number {',
    "   const cleaned = input.trim();",
    '-  return Number(cleaned);',
    '+  const [whole, fraction] = cleaned.split(".");',
    '+  return Number(whole) * 100 + Number(fraction);',
    ' }',
  ].join('\n'),
};

const site = (path: string, line: number, text = 'x', more: Partial<ImpactSite> = {}): ImpactSite => ({ path, line, text, ...more });

/** Lookups that answer from tables; a name in `fail` throws. */
function fakeLookups(table: {
  references?: Record<string, ImpactSite[]>;
  tests?: Record<string, ImpactSite[]>;
  search?: (pattern: string) => ImpactSite[];
  fail?: string[];
  enclosing?: (path: string, line: number) => string | undefined;
}): ImpactLookups & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    scope: 'repository',
    references(name) {
      calls.push(`references ${name}`);
      if (table.fail?.includes(name)) return Promise.reject(new Error('boom'));
      return Promise.resolve({ sites: table.references?.[name] ?? [] });
    },
    testsFor(name) {
      calls.push(`tests ${name}`);
      return Promise.resolve({ sites: table.tests?.[name] ?? [] });
    },
    search(pattern) {
      calls.push(`search ${pattern.length > 40 ? 'implementers' : 'word'}`);
      return Promise.resolve({ sites: table.search?.(pattern) ?? [] });
    },
    ...(table.enclosing ? { enclosing: (p: string, line: number) => Promise.resolve(table.enclosing?.(p, line)) } : {}),
  };
}

void test('changed keys: constants in code and keys in configuration, with how they changed', () => {
  const keys = changedKeys([
    {
      filePath: 'app/settings.py',
      hunkHeader: '@@ -1,4 +1,4 @@',
      content: ' UPLOAD_BUCKET = "x"\n-UPLOAD_RETRY_LIMIT = 3\n+RETRY_POLICY = {"uploads": 5}\n-TIMEOUT_SECONDS = 10\n+TIMEOUT_SECONDS = 20\n',
    },
    { filePath: 'config/app.yaml', hunkHeader: '@@ -1,2 +1,2 @@', content: '-retry.maxAttempts: 3\n+retry.maxAttempts: 5\n' },
    // A test file's constants are not the code's.
    { filePath: 'tests/test_settings.py', hunkHeader: '@@ -1 +1 @@', content: '-EXPECTED_LIMIT = 3\n+EXPECTED_LIMIT = 5\n' },
    // Lower-case code names are not constants.
    { filePath: 'src/a.ts', hunkHeader: '@@ -1 +1 @@', content: '-const limit = 3;\n+export const MAX_ITEMS: number = 4;\n' },
  ]);
  assert.deepEqual(
    keys.map((key) => [key.path, key.key, key.kind, key.change]),
    [
      ['app/settings.py', 'UPLOAD_RETRY_LIMIT', 'constant', 'removed'],
      ['app/settings.py', 'RETRY_POLICY', 'constant', 'added'],
      ['app/settings.py', 'TIMEOUT_SECONDS', 'constant', 'modified'],
      ['config/app.yaml', 'maxAttempts', 'config key', 'modified'],
      ['src/a.ts', 'MAX_ITEMS', 'constant', 'added'],
    ]
  );
});

void test('targets: changed and removed definitions and keys, never added ones or tests, capped', () => {
  const { targets, skipped } = impactTargets(
    [
      symbol({ name: 'parseAmount' }),
      symbol({ name: 'InvalidAmountError', kind: 'class', change: 'added' }),
      symbol({ name: 'legacyRound', change: 'removed', side: 'before' }),
      symbol({ name: 'CacheStore', kind: 'interface', path: 'src/store.ts' }),
      symbol({ name: 'set', kind: 'method', owner: 'CacheStore', path: 'src/store.ts' }),
      symbol({ name: 'save', kind: 'method', owner: 'SessionCache', path: 'src/session.ts' }),
      symbol({ name: 'it parses', kind: 'test' }),
      symbol({ name: 'helper', path: 'tests/helpers.ts' }),
    ],
    [
      { path: 'app/settings.py', key: 'UPLOAD_RETRY_LIMIT', kind: 'constant', change: 'removed' },
      { path: 'app/settings.py', key: 'RETRY_POLICY', kind: 'constant', change: 'added' },
    ]
  );
  assert.deepEqual(
    targets.map((target) => [target.label, target.change, target.implementersOf ?? '-', Object.entries(target.wants).filter(([, on]) => on).map(([key]) => key).join('+')]),
    [
      ['parseAmount', 'modified', '-', 'callers+tests'],
      ['legacyRound', 'removed', '-', 'dependents'],
      ['CacheStore', 'modified', 'CacheStore', 'callers'],
      // Its owner is a target: the owner's entry lists the implementers once.
      ['set', 'modified', '-', 'callers+tests'],
      // A method of a type that is not a target: its overriders are its owner's implementers.
      ['save', 'modified', 'SessionCache', 'callers+tests'],
      ['UPLOAD_RETRY_LIMIT', 'removed', '-', 'dependents'],
    ]
  );
  assert.deepEqual(skipped, []);
  const capped = impactTargets(
    Array.from({ length: 5 }, (_, index) => symbol({ name: `f${index}` })),
    [],
    3
  );
  assert.equal(capped.targets.length, 3);
  assert.deepEqual(capped.skipped, ['f3', 'f4']);
});

void test('an entry keeps callers outside the diff and outside the symbol, never imports or tests, capped per symbol', () => {
  const target: ImpactTarget = {
    label: 'parseAmount',
    name: 'parseAmount',
    path: 'src/money/parse.ts',
    kind: 'function',
    change: 'modified',
    own: { start: 3, end: 9 },
    wants: { callers: true, tests: true, readers: false, dependents: false },
  };
  const diff = new Map([['src/money/parse.ts', new Set([3, 4, 5, 6, 7, 8])], ['src/checkout/cart.ts', new Set([40])]]);
  const callers = Array.from({ length: 10 }, (_, index) => site(`src/caller${index}.ts`, 5, 'parseAmount(x)'));
  const entry = impactEntry(
    target,
    {
      references: {
        sites: [
          site('src/money/parse.ts', 4, 'parseAmount(input)'),
          site('src/checkout/cart.ts', 40, 'parseAmount(price)'),
          site('src/checkout/cart.ts', 11, "import { parseAmount } from '../money';"),
          site('tests/money/parse.test.ts', 6, 'parseAmount("12.50")'),
          ...callers,
          callers[0],
        ],
      },
      tests: { sites: [site('tests/money/parse.test.ts', 6), site('tests/money/parse.test.ts', 9)] },
    },
    diff,
    IMPACT_CAPS.sitesPerSymbol
  );
  assert.equal(entry.totals.callers, 10, 'the same site twice counts once; own lines, the diff, imports and tests are left out');
  assert.equal(entry.callers.length, IMPACT_CAPS.sitesPerSymbol);
  assert.ok(entry.callers.every((caller) => caller.path.startsWith('src/caller')));
  assert.deepEqual(
    entry.tests.map((test) => test.path),
    ['tests/money/parse.test.ts'],
    'one site per test file'
  );
  assert.ok(entry.testsChecked && entry.usesChecked);
});

void test('a removed symbol lists every use left at head; implementers name their type', () => {
  const removed = impactEntry(
    { label: 'legacyRound', name: 'legacyRound', path: 'src/round.ts', kind: 'function', change: 'removed', wants: { callers: false, tests: false, readers: false, dependents: true } },
    { references: { sites: [site('src/pay.ts', 3, 'legacyRound(x)'), site('tests/round.test.ts', 2, 'legacyRound(1)')] } },
    new Map()
  );
  assert.deepEqual(removed.dependents.map((one) => one.path), ['src/pay.ts', 'tests/round.test.ts']);
  const typed = impactEntry(
    { label: 'CacheStore', name: 'CacheStore', path: 'src/store.ts', kind: 'interface', change: 'modified', implementersOf: 'CacheStore', wants: { callers: true, tests: false, readers: false, dependents: false } },
    {
      implementers: {
        sites: [
          site('src/redis.ts', 4, 'export class RedisStore implements CacheStore {'),
          site('src/rs/store.rs', 9, 'impl CacheStore for DiskStore {'),
          // The interface itself extending another one is not its implementer.
          site('src/store.ts', 2, 'export interface CacheStore extends Closeable {'),
        ],
      },
    },
    new Map()
  );
  assert.deepEqual(typed.implementers.map((one) => one.in), ['RedisStore', 'DiskStore']);
});

void test('implementer patterns read alike in git grep -E and in JavaScript', () => {
  const lines = [
    'export class RedisStore implements CacheStore {',
    'class MemoryStore extends Base implements Other, CacheStore {',
    'impl CacheStore for DiskStore {',
    'impl<T> store::CacheStore<T> for Wrapped<T> {',
    'class PgStore(CacheStore):',
    'public class SqlStore : CacheStore',
  ];
  const decoys = ['const store: CacheStore = make();', 'class CacheStoreFactory {', 'implements MyCacheStore {'];
  const pattern = impactPatterns.implementers('CacheStore');
  const js = new RegExp(pattern);
  for (const line of lines) assert.ok(js.test(line), line);
  for (const line of decoys) assert.ok(!js.test(line), line);
  assert.deepEqual(lines.map(implementerName), ['RedisStore', 'MemoryStore', 'DiskStore', 'Wrapped', 'PgStore', 'SqlStore']);
  // The same pattern in Git's extended regular expressions, as the research clone's search runs it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impact-patterns-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), [...lines, ...decoys].join('\n') + '\n');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['add', '-A'], { cwd: dir });
    const found = execFileSync('git', ['grep', '-n', '-E', '-e', pattern, '--', 'a.txt'], { cwd: dir, encoding: 'utf8' });
    assert.deepEqual(
      found.trim().split('\n').map((row) => Number(row.split(':')[1])),
      lines.map((_, index) => index + 1)
    );
    const word = execFileSync('git', ['grep', '-c', '-E', '-e', impactPatterns.word('CacheStore'), '--', 'a.txt'], { cwd: dir, encoding: 'utf8' });
    assert.equal(word.trim(), `a.txt:${lines.length + 1}`, 'a whole word: not CacheStoreFactory or MyCacheStore');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test('collecting fails soft: a lookup that throws is a gap, and the rest are still looked up', async () => {
  const lookups = fakeLookups({
    references: { parseAmount: [site('src/cart.ts', 11, 'parseAmount(price) * 100')] },
    tests: { parseAmount: [] },
    fail: ['formatCents'],
    enclosing: (file) => (file === 'src/cart.ts' ? 'addLineItem' : undefined),
  });
  const map = await collectImpact({
    symbols: [symbol({ name: 'formatCents', path: 'src/money/format.ts' }), symbol({ name: 'parseAmount' })],
    hunks: [HUNK],
    lookups,
  });
  assert.deepEqual(map.entries.map((entry) => entry.label), ['formatCents', 'parseAmount']);
  assert.equal(map.entries[0].usesChecked, false, 'its references failed: not "no callers"');
  assert.deepEqual(map.entries[1].callers, [site('src/cart.ts', 11, 'parseAmount(price) * 100', { in: 'addLineItem' })]);
  assert.ok(map.gaps.some((gap) => /1 references lookup failed/.test(gap)));
  const section = impactPromptSection(map);
  assert.match(section, /^<impact_map>/);
  assert.match(section, /src\/cart\.ts:11 addLineItem/);
  assert.match(section, /tests: none name it/);
  // The map is leads for questions, never facts.
  assert.match(section, /not findings/);
  // formatCents was not checked, so it is never listed as having no callers.
  assert.doesNotMatch(section, /No callers or readers outside the diff: `formatCents`/);
});

void test('collecting stops at its time limit and names what it did not look up', async () => {
  let clock = 0;
  const lookups = fakeLookups({ references: { a: [site('src/x.ts', 1, 'a()')] } });
  const map = await collectImpact({
    symbols: [symbol({ name: 'a' }), symbol({ name: 'b' }), symbol({ name: 'c' })],
    hunks: [],
    lookups: {
      ...lookups,
      // Each lookup takes the clock past the limit: the first symbol finishes, the rest are not started.
      references: (name, rev) => {
        clock += 600;
        return lookups.references(name, rev);
      },
    },
    caps: { timeMs: 1000 },
    now: () => clock,
  });
  assert.deepEqual(map.entries.map((entry) => entry.label), ['a']);
  assert.ok(map.gaps.some((gap) => gap.includes('b, c not looked up')), map.gaps.join('\n'));
});

void test('the planner section stays within its line cap; a topic gets only its files', () => {
  const many = (index: number) => ({
    label: `f${index}`,
    name: `f${index}`,
    path: index % 2 ? 'src/a.ts' : 'src/b.ts',
    kind: 'function',
    change: 'modified' as const,
    callers: [site('src/c.ts', index + 1, '', { in: 'caller' })],
    implementers: [],
    tests: [],
    readers: [],
    dependents: [],
    totals: { callers: 1, implementers: 0, tests: 0, readers: 0, dependents: 0 },
    testsChecked: true,
    usesChecked: true,
  });
  const map: ImpactMap = { scope: 'repository', entries: Array.from({ length: 30 }, (_, index) => many(index)), gaps: ['one gap'] };
  const lines = impactLines(map);
  assert.ok(lines.length <= IMPACT_CAPS.lines, `${lines.length} lines`);
  assert.ok(lines.some((line) => /more changed symbols .* left out/.test(line)));
  const topic = topicImpactSection(map, ['src/a.ts']);
  assert.match(topic, /^<impact>/);
  assert.doesNotMatch(topic, /`f0`/, 'src/b.ts is another topic’s');
  assert.match(topic, /`f1`/);
  assert.equal(topicImpactSection(map, ['src/other.ts']), '');
  assert.equal(impactPromptSection(undefined), '');
  assert.equal(impactPromptSection({ scope: 'repository', entries: [], gaps: [] }), '');
});

void test('topic signals count uses outside the diff and name the question kinds they point to', () => {
  const entry = (over: Partial<ImpactMap['entries'][number]>): ImpactMap['entries'][number] => ({
    label: 'x',
    name: 'x',
    path: 'src/a.ts',
    kind: 'function',
    change: 'modified',
    callers: [],
    implementers: [],
    tests: [],
    readers: [],
    dependents: [],
    totals: { callers: 0, implementers: 0, tests: 0, readers: 0, dependents: 0 },
    testsChecked: false,
    usesChecked: true,
    ...over,
  });
  const map: ImpactMap = {
    scope: 'repository',
    entries: [
      entry({ totals: { callers: 3, implementers: 0, tests: 0, readers: 0, dependents: 0 }, testsChecked: true }),
      entry({ path: 'config/app.yaml', kind: 'config key', totals: { callers: 0, implementers: 0, tests: 0, readers: 2, dependents: 0 } }),
      entry({ path: 'src/b.ts', change: 'removed', totals: { callers: 0, implementers: 0, tests: 0, readers: 0, dependents: 1 } }),
    ],
    gaps: [],
  };
  assert.deepEqual(topicImpactSignals(map, ['src/a.ts']), { outside: 3, flagged: ['callers-contract', 'tested'] });
  assert.deepEqual(topicImpactSignals(map, ['config/app.yaml', 'src/b.ts']), { outside: 3, flagged: ['config-readers', 'removed-dependents'] });
  assert.deepEqual(topicImpactSignals(undefined, ['src/a.ts']), { outside: 0, flagged: [] });
});

void test('lookups over files in memory: references, tests, searches and the enclosing definition', async () => {
  const lookups = memoryImpactLookups({
    base: {
      'src/cart.ts': "import { parseAmount } from './money';\nexport function addLineItem(price: string) {\n  return parseAmount(price) * 100;\n}\n",
      'tests/money.test.ts': "assert.equal(parseAmount('1'), 1);\n",
    },
    head: { 'src/money.ts': 'export function parseAmount(input: string) {}\n' },
    definitions: (_path, text) =>
      Promise.resolve(text.includes('addLineItem') ? [{ name: 'addLineItem', start: 2, end: 4 }] : []),
  });
  assert.equal(lookups.scope, 'pr-files');
  const references = await lookups.references('parseAmount', 'head');
  // Without a parser, whole words, import lines too: a removed symbol's import is a use (callers leave it out).
  assert.deepEqual(
    references.sites.map((one) => `${one.path}:${one.line}`).sort(),
    ['src/cart.ts:1', 'src/cart.ts:3', 'src/money.ts:1', 'tests/money.test.ts:1']
  );
  assert.deepEqual((await lookups.testsFor('parseAmount')).sites.map((one) => one.path), ['tests/money.test.ts']);
  assert.equal(await lookups.enclosing?.('src/cart.ts', 3, 'head'), 'addLineItem');
  // The base side has no head-only file.
  assert.ok(!(await lookups.references('parseAmount', 'base')).sites.some((one) => one.path === 'src/money.ts'));
});

void test('the dependency graph adds callers outside the diff that the lookups did not find', () => {
  const graph = {
    calls: {
      nodes: [
        { id: 'src/jobs.ts#rebill', label: 'rebill()', path: 'src/jobs.ts', line: 7, status: 'context' as const },
        { id: 'src/money/parse.ts#parseAmount', label: 'parseAmount()', path: 'src/money/parse.ts', line: 3, status: 'changed' as const },
        { id: 'src/money/other.ts#other', label: 'other()', path: 'src/money/other.ts', line: 2, status: 'changed' as const },
      ],
      edges: [
        { from: 'src/jobs.ts#rebill', to: 'src/money/parse.ts#parseAmount', status: 'unchanged' as const },
        { from: 'src/money/other.ts#other', to: 'src/money/parse.ts#parseAmount', status: 'added' as const },
      ],
      total: { nodes: 3, edges: 2 },
      omitted: { nodes: 0, edges: 0 },
      added: 1,
      removed: 0,
    },
  };
  assert.deepEqual(graphCallers(graph, { name: 'parseAmount', path: 'src/money/parse.ts' }, new Map()), [
    { path: 'src/jobs.ts', line: 7, text: '', kind: 'call', in: 'rebill' },
  ]);
  assert.deepEqual(graphCallers(undefined, { name: 'parseAmount', path: 'src/money/parse.ts' }, new Map()), []);
});

void test('clone lookups search the whole repository, else the PR’s folders with a note; enclosing names the owner', async () => {
  const asked: unknown[] = [];
  const lookups = cloneImpactLookups({
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
    tools: {
      references: (input) => {
        asked.push(input);
        if ((input as { wholeRepo?: boolean }).wholeRepo) return Promise.reject(new ResearchToolError('too large', { uncharged: true }));
        return Promise.resolve({
          symbol: 'x',
          references: [{ repo: 'a/b', path: 'src/c.ts', rev: 'b'.repeat(40), startLine: 4, endLine: 4, kind: 'call', text: 'x()' }],
          unchecked: ['README.md'],
          scope: ['src'],
          truncated: false,
        });
      },
      tests_for: () => Promise.resolve({ symbol: 'x', references: [], unchecked: [], scope: [], truncated: false }),
      search: () => Promise.reject(new ResearchToolError('The pattern could not be searched.')),
    },
    text: () => Promise.resolve('class Cart {\n  add() {\n    x();\n  }\n}\n'),
    definitions: () =>
      Promise.resolve([
        { kind: 'class', name: 'Cart', start: 1, end: 5 },
        { kind: 'method', name: 'add', start: 2, end: 4 },
      ] as SyntaxDefinition[]),
  });
  const found = await lookups.references('x', 'head');
  assert.deepEqual(asked, [
    { symbol: 'x', rev: 'b'.repeat(40), wholeRepo: true },
    { symbol: 'x', rev: 'b'.repeat(40) },
  ]);
  assert.deepEqual(found.sites, [{ path: 'src/c.ts', line: 4, text: 'x()', kind: 'call' }]);
  assert.equal(found.unchecked, 1);
  assert.match(found.note ?? '', /only the PR’s folders/);
  // Any other failure is the map's to record as a gap.
  // A charged refusal is not narrowed: the map records it as a failed lookup.
  await assert.rejects(lookups.search('x', 'head'), /could not be searched/);
  assert.equal(await lookups.enclosing?.('src/c.ts', 3, 'head'), 'Cart.add');
  assert.equal(innermostName([], 3), undefined);
});

// ── Writers' impact slice ───────────────────────────────────────────────────

const TTL_MAP: ImpactMap = {
  scope: 'repository',
  gaps: ['Go types satisfy interfaces without naming them: their implementers are not found.'],
  entries: [
    {
      label: 'CacheStore',
      name: 'CacheStore',
      path: 'src/cache/store.ts',
      kind: 'interface',
      change: 'modified',
      callers: [],
      implementers: [
        site('src/cache/redis-store.ts', 4, 'export class RedisStore implements CacheStore {', { in: 'RedisStore' }),
        site('src/cache/memory-store.ts', 3, 'export class MemoryStore implements CacheStore {', { in: 'MemoryStore' }),
      ],
      tests: [],
      readers: [],
      dependents: [],
      totals: { callers: 0, implementers: 2, tests: 0, readers: 0, dependents: 0 },
      testsChecked: false,
      usesChecked: true,
    },
  ],
};

void test('a writer gets its topic’s slice of the map with the gaps, capped, and nothing for other files', () => {
  const slice = writerImpactSection(TTL_MAP, ['src/cache/store.ts']);
  assert.match(slice, /^\n\n<impact>/);
  assert.match(slice, /src\/cache\/redis-store\.ts:4 RedisStore/);
  assert.match(slice, /Not checked: Go types/);
  assert.equal(writerImpactSection(TTL_MAP, ['src/other.ts']), '');
  assert.equal(writerImpactSection(undefined, ['src/cache/store.ts']), '');
  const many: ImpactMap = { ...TTL_MAP, gaps: Array.from({ length: 30 }, (_, index) => `gap ${index}`) };
  assert.ok(writerImpactSection(many, ['src/cache/store.ts']).split('\n').length <= WRITER_IMPACT_LINES + 5);
});

void test('the grounding check accepts what a writer’s impact slice names, as it does code in the context', () => {
  const sentence = '`RedisStore` and `MemoryStore` implement `CacheStore` (src/cache/redis-store.ts:4).';
  const without = buildGroundingMaterial({ diff: ['+  set(key: string, value: string, ttlSeconds: number): Promise<void>;'], context: ['<topic>TTL</topic>'] });
  assert.ok(checkGrounding(sentence, without).some((item) => item.text.includes('RedisStore')), 'not grounded without the slice');
  const withSlice = buildGroundingMaterial({
    diff: ['+  set(key: string, value: string, ttlSeconds: number): Promise<void>;'],
    context: [`<topic>TTL</topic>${writerImpactSection(TTL_MAP, ['src/cache/store.ts'])}`],
  });
  assert.deepEqual(checkGrounding(sentence, withSlice), []);
});

void test('writers read the slice by one shared directive: state with file:line, raise the rest, never invent', () => {
  assert.match(IMPACT_WRITER_DIRECTIVE, /<impact>/);
  assert.match(IMPACT_WRITER_DIRECTIVE, /file:line/);
  assert.match(IMPACT_WRITER_DIRECTIVE, /open question/);
  assert.match(IMPACT_WRITER_DIRECTIVE, /Never name a caller/);
  assert.equal(IMPACT_WRITER_DIRECTIVE.split('\n').length, 1);
});

// ── Review round 1 ──────────────────────────────────────────────────────────

void test('a file the PR deletes is not at head in the files-in-memory lookups', async () => {
  const lookups = memoryImpactLookups({
    base: { 'src/old.ts': 'legacyRound(1);\n', 'src/keep.ts': 'legacyRound(2);\n' },
    head: {},
    deleted: ['src/old.ts'],
  });
  assert.deepEqual(
    (await lookups.references('legacyRound', 'head')).sites.map((one) => one.path),
    ['src/keep.ts']
  );
  assert.deepEqual(
    (await lookups.references('legacyRound', 'base')).sites.map((one) => one.path).sort(),
    ['src/keep.ts', 'src/old.ts']
  );
});

void test('an entry whose only signal is "no tests" is listed, so the planner can ask a tested question', () => {
  const map: ImpactMap = {
    scope: 'repository',
    gaps: [],
    entries: [
      {
        label: 'ApplyDiscount',
        name: 'ApplyDiscount',
        path: 'pricing/discount.go',
        kind: 'function',
        change: 'modified',
        callers: [],
        implementers: [],
        tests: [],
        readers: [],
        dependents: [],
        totals: { callers: 0, implementers: 0, tests: 0, readers: 0, dependents: 0 },
        testsChecked: true,
        usesChecked: true,
      },
    ],
  };
  const section = impactPromptSection(map);
  assert.match(section, /`ApplyDiscount` function, modified/);
  assert.match(section, /tests: none name it/);
});

void test('changed keys skip lockfiles, fixtures, test and generated files, and a manifest’s dependencies', () => {
  const hunk = (filePath: string, content: string) => ({ filePath, hunkHeader: '@@ -1,4 +1,4 @@', content });
  const keys = changedKeys([
    hunk('package-lock.json', '-    "lodash": "4.17.20",\n+    "lodash": "4.17.21",\n'),
    hunk('Cargo.lock', '-version = "1.0.1"\n+version = "1.0.2"\n'),
    hunk('tests/fixtures/config.json', '-  "maxAttempts": 3,\n+  "maxAttempts": 5,\n'),
    hunk('src/__fixtures__/app.yaml', '-retries: 3\n+retries: 4\n'),
    // A manifest's keys are scripts, metadata and dependencies.
    hunk(
      'package.json',
      '-    "typescript": "^5.4.0",\n+    "typescript": "^5.5.0",\n-  "maxWorkers": 2,\n+  "maxWorkers": 4,\n-    "test": "a",\n+    "test": "b",\n'
    ),
    hunk('Cargo.toml', '-serde = { version = "1.0" }\n+serde = { version = "1.1" }\n'),
    // CI files are the CI's keys.
    hunk('.github/workflows/ci.yml', '-  timeout_minutes: 10\n+  timeout_minutes: 20\n'),
    // Plain words are not settings; dotted, camelCase, snake_case and UPPER_SNAKE keys are.
    hunk(
      'config/app.yaml',
      '-name: shop\n+name: store\n-steps: 2\n+steps: 3\n-retryLimit: 3\n+retryLimit: 5\n-max_attempts: 3\n+max_attempts: 4\n'
    ),
    hunk('config/app.env', '-UPLOAD_LIMIT=3\n+UPLOAD_LIMIT=5\n'),
  ]);
  assert.deepEqual(
    keys.map((key) => `${key.path}:${key.key}`),
    ['config/app.yaml:retryLimit', 'config/app.yaml:max_attempts', 'config/app.env:UPLOAD_LIMIT']
  );
});

void test('a constant is an assignment: never a comparison or a condition', () => {
  const keys = changedKeys([
    {
      filePath: 'app/limits.py',
      hunkHeader: '@@ -1,3 +1,3 @@',
      content: '-if MAX_ITEMS == 3:\n+if MAX_ITEMS == 4:\n-while RETRY_LIMIT == 2:\n+MAX_ITEMS = 4\n',
    },
  ]);
  assert.deepEqual(
    keys.map((key) => `${key.key}:${key.change}`),
    ['MAX_ITEMS:added']
  );
});

void test('a symbol named in too many files narrows to the PR’s folders, else is truncated, never "no callers"', async () => {
  const tooMany = () => Promise.reject(new ResearchToolError('Too many files name this symbol; narrow the paths.'));
  const references = (wholeRepo: boolean) =>
    wholeRepo
      ? tooMany()
      : Promise.resolve({
          symbol: 'save',
          references: [{ repo: 'a/b', path: 'src/c.ts', rev: 'b'.repeat(40), startLine: 4, endLine: 4, kind: 'call', text: 'save()' }],
          unchecked: [],
          scope: ['src'],
          truncated: false,
        });
  const lookups = (narrowed: (wholeRepo: boolean) => Promise<unknown>) =>
    cloneImpactLookups({
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
      tools: {
        references: (input) => narrowed((input as { wholeRepo?: boolean }).wholeRepo === true) as never,
        tests_for: () => Promise.resolve({ symbol: 'x', references: [], unchecked: [], scope: [], truncated: false }),
        search: (input) =>
          (input as { wholeRepo?: boolean }).wholeRepo ? tooMany() : Promise.resolve({ matches: [], scope: [], truncated: false }),
      },
    });
  const narrowedOnce = await lookups(references).references('save', 'head');
  assert.deepEqual(narrowedOnce.sites.map((one) => one.path), ['src/c.ts']);
  assert.match(narrowedOnce.note ?? '', /only the PR’s folders/);
  const everywhere = lookups(() => tooMany());
  const truncated = await everywhere.references('save', 'head');
  assert.deepEqual([truncated.sites, truncated.truncated], [[], true]);
  const map = await collectImpact({ symbols: [symbol({ name: 'save' })], hunks: [], lookups: everywhere });
  assert.equal(map.entries[0].usesChecked, false);
  assert.doesNotMatch(impactPromptSection(map), /No callers or readers outside the diff: `save`/);
  assert.match(impactPromptSection(map), /too many files/);
});

void test('a method’s owner’s subclasses are listed as "may override", never as overriders', () => {
  const entry = impactEntry(
    {
      label: 'Store.save',
      name: 'save',
      path: 'src/store.ts',
      kind: 'method',
      change: 'modified',
      implementersOf: 'Store',
      wants: { callers: true, tests: false, readers: false, dependents: false },
    },
    { implementers: { sites: [site('src/disk.ts', 3, 'export class DiskStore extends Store {')] } },
    new Map()
  );
  const section = impactPromptSection({ scope: 'repository', gaps: [], entries: [entry] });
  assert.match(section, /subclasses or implementers of its type \(may override save\) \(1\): src\/disk\.ts:3 DiskStore/);
  assert.match(IMPACT_WRITER_DIRECTIVE, /may override/);
});

void test('a lookup that throws at once is a failed lookup, not a failed map', async () => {
  const map = await collectImpact({
    symbols: [symbol({ name: 'a' })],
    hunks: [],
    lookups: {
      scope: 'repository',
      references: () => {
        throw new Error('sync boom');
      },
      testsFor: () => Promise.resolve({ sites: [] }),
      search: () => Promise.resolve({ sites: [] }),
    },
  });
  assert.equal(map.entries[0].usesChecked, false);
  assert.ok(map.gaps.some((gap) => /references lookup failed/.test(gap)));
});

void test('a removed symbol whose lookup failed prints no bare header', () => {
  const entry = impactEntry(
    {
      label: 'legacyRound',
      name: 'legacyRound',
      path: 'src/round.ts',
      kind: 'function',
      change: 'removed',
      wants: { callers: false, tests: false, readers: false, dependents: true },
    },
    {},
    new Map()
  );
  assert.equal(impactPromptSection({ scope: 'repository', gaps: [], entries: [entry] }), '');
});

void test('a removed symbol still imported or re-exported has uses left; callers never count an import', () => {
  const removed = impactEntry(
    {
      label: 'legacyRound',
      name: 'legacyRound',
      path: 'src/round.ts',
      kind: 'function',
      change: 'removed',
      wants: { callers: false, tests: false, readers: false, dependents: true },
    },
    {
      references: {
        sites: [
          site('src/index.ts', 1, "export { legacyRound } from './round';"),
          site('src/pay.ts', 1, "import { legacyRound } from './round';"),
        ],
      },
    },
    new Map()
  );
  assert.equal(removed.totals.dependents, 2);
  assert.match(impactPromptSection({ scope: 'repository', gaps: [], entries: [removed] }), /still used at head \(2\)/);
  const changed = impactEntry(
    {
      label: 'parseAmount',
      name: 'parseAmount',
      path: 'src/parse.ts',
      kind: 'function',
      change: 'modified',
      wants: { callers: true, tests: false, readers: false, dependents: false },
    },
    {
      references: {
        sites: [site('src/cart.ts', 1, "import { parseAmount } from './money';"), site('src/cart.ts', 5, 'parseAmount(x)')],
      },
    },
    new Map()
  );
  assert.deepEqual(
    changed.callers.map((one) => one.line),
    [5]
  );
});

void test('a lookup still running when the map is cancelled is aborted and handed back, for the clone’s release', async () => {
  let aborted = false;
  let finish = () => {};
  let started = () => {};
  const running = new Promise<void>((resolve) => (started = resolve));
  const pending: Promise<unknown>[] = [];
  const lookups: ImpactLookups = {
    scope: 'repository',
    references: (_name, _rev, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => (aborted = true), { once: true });
        finish = () => resolve({ sites: [] });
        started();
      }),
    testsFor: () => Promise.resolve({ sites: [] }),
    search: () => Promise.resolve({ sites: [] }),
  };
  const controller = new AbortController();
  const map = collectImpact({
    symbols: [symbol({ name: 'a' })],
    hunks: [],
    lookups,
    signal: controller.signal,
    onPending: (work) => pending.push(work),
  });
  await running;
  // Cancelling stops the wait at once, whatever the lookup does.
  controller.abort(new Error('cancelled'));
  await assert.rejects(map, /cancelled/);
  assert.equal(aborted, true, 'the lookup’s own signal aborted');
  assert.equal(pending.length, 1, 'the running lookup is handed back');
  finish();
  await Promise.all(pending);
});
