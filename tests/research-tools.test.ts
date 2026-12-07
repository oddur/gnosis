import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import * as TreeSitter from 'web-tree-sitter';
import { createSyntaxEngine, syntaxLanguage } from '../lib/syntax-scope';
import {
  ResearchToolError,
  createResearchTools,
  isTestPath,
  pinnedRev,
  repoPath,
  touchedScope,
} from '../lib/research-tools';
import { READ_LINE_LIMIT, SEARCH_MATCH_LIMIT, type ResearchRunSpec } from '../lib/research-tools-types';
import { runStoreGit } from '../src/conflict-object-store';

/** The research code tools against a small repository made here, with real Git and the bundled tree-sitter grammars. */
const exec = promisify(execFile);
const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
const engine = createSyntaxEngine(TreeSitter, {
  runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
  grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
  tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
});
const references = async (file: string, text: string, symbol: string) => {
  const language = syntaxLanguage(file);
  return language ? engine.references(language, text, symbol) : undefined;
};

const CALLER = `// computeTotal is called below, and named in this comment
import { computeTotal } from './total';
const label = "computeTotal";
export function run(items: number[]) {
  const totals = computeTotals(items);
  return computeTotal(items) + helper.computeTotal(items);
}
`;

let dir: string;
let spec: ResearchRunSpec;

/** A repository with a base commit and a head commit. The PR touches lib/billing/total.ts. */
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gnosis-research-tools-'));
  const git = async (...args: string[]) =>
    (await exec('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: dir })).stdout.trim();
  const write = async (file: string, text: string) => {
    await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fs.writeFile(path.join(dir, file), text);
  };
  await git('init', '-q', '-b', 'main');
  await write('lib/billing/total.ts', 'export function computeTotal(items: number[]) {\n  return items.length;\n}\n');
  await write('lib/billing/caller.ts', CALLER);
  await write('lib/billing/notes.md', 'computeTotal(items) is documented here.\n');
  await write('lib/other/elsewhere.ts', 'computeTotal([1]);\n');
  await write('tests/total.test.ts', "import { computeTotal } from '../lib/billing/total';\ncomputeTotal([]);\n");
  await write('lib/billing/total.test.ts', 'computeTotal([2]);\n');
  await write('README.md', '# Example\n');
  await write(
    'lib/billing/long.ts',
    Array.from({ length: READ_LINE_LIMIT + 50 }, (_, i) => `// line ${i + 1}`).join('\n') + '\n'
  );
  // Many matching files, to overflow the search cap (each file counts at most 20 matches).
  for (let i = 0; i < 8; i++)
    await write(`lib/billing/many/m${i}.ts`, Array.from({ length: 20 }, () => 'marker();').join('\n') + '\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'base');
  const baseSha = await git('rev-parse', 'HEAD');
  await write(
    'lib/billing/total.ts',
    'export function computeTotal(items: number[]) {\n  return items.reduce((a, b) => a + b, 0);\n}\n'
  );
  await git('commit', '-q', '-am', 'head');
  const headSha = await git('rev-parse', 'HEAD');
  await git('commit', '-q', '--allow-empty', '-m', 'later');
  spec = { repo: 'acme/shop', number: 7, baseSha, headSha, touchedPaths: ['lib/billing/total.ts'] };
});
after(() => fs.rm(dir, { recursive: true, force: true }));

const tools = () =>
  createResearchTools({
    spec,
    git: (args, options) => runStoreGit(dir, args, new AbortController().signal, options),
    references,
  });
const refused = (pattern: RegExp) => (error: unknown) =>
  error instanceof ResearchToolError && pattern.test(error.message);

void test('revisions are pinned to the PR’s base and head; anything else is refused', async () => {
  assert.equal(pinnedRev(spec, 'base'), spec.baseSha);
  assert.equal(pinnedRev(spec, 'HEAD'), spec.headSha);
  assert.equal(pinnedRev(spec, spec.headSha.slice(0, 10)), spec.headSha);
  const later = (await exec('git', ['rev-parse', 'main'], { cwd: dir })).stdout.trim();
  for (const rev of [later, 'main', 'HEAD~1', spec.headSha.slice(0, 6), '', 42])
    assert.throws(() => pinnedRev(spec, rev), refused(/not this PR’s base|must be/), String(rev));
  const t = tools();
  await assert.rejects(t.read({ path: 'README.md', rev: later }), refused(/not this PR’s base/));
  await assert.rejects(t.search({ pattern: 'x', rev: 'main' }), refused(/not this PR’s base/));
  await assert.rejects(t.list({ dir: '', rev: later }), refused(/not this PR’s base/));
});

void test('paths stay inside the repository', () => {
  assert.equal(repoPath('./lib//billing/'), 'lib/billing');
  assert.equal(repoPath('.'), '');
  for (const bad of ['/etc/passwd', '../x', 'lib/../../x', 'a\0b'])
    assert.throws(() => repoPath(bad), ResearchToolError, bad);
  assert.deepEqual(touchedScope(['lib/billing/total.ts', 'lib/billing/x/y.ts', 'package.json', 'lib/billingx/z.ts']), [
    'lib/billing',
    'package.json',
    'lib/billingx',
  ]);
});

void test('search stays in the touched folders unless it asks for the whole repository', async () => {
  const t = tools();
  const near = await t.search({ pattern: 'computeTotal\\(', rev: 'head' });
  assert.deepEqual(near.scope, ['lib/billing']);
  assert.ok(near.matches.length > 0);
  assert.ok(near.matches.every((match) => match.path.startsWith('lib/billing/')));
  const first = near.matches.find((match) => match.path === 'lib/billing/total.ts');
  assert.deepEqual(first && { ...first }, {
    repo: 'acme/shop',
    path: 'lib/billing/total.ts',
    rev: spec.headSha,
    startLine: 1,
    endLine: 1,
    text: 'export function computeTotal(items: number[]) {',
  });
  const whole = await t.search({ pattern: 'computeTotal\\(\\[1\\]\\)', rev: 'base', wholeRepo: true });
  assert.deepEqual(
    whole.matches.map((match) => match.path),
    ['lib/other/elsewhere.ts']
  );
  await assert.rejects(t.search({ pattern: 'x', rev: 'head', paths: ['lib/other'] }), refused(/outside the folders/));
  const narrowed = await t.search({ pattern: 'reduce', rev: 'base', paths: ['lib/billing/total.ts'] });
  assert.equal(narrowed.matches.length, 0, 'the base commit has no reduce');
  await assert.rejects(t.search({ pattern: '(', rev: 'head' }), refused(/could not search/));
});

void test('search is capped', async () => {
  const result = await tools().search({ pattern: 'marker', rev: 'head' });
  assert.equal(result.matches.length, SEARCH_MATCH_LIMIT);
  assert.equal(result.truncated, true);
});

void test('read returns numbered lines at the asked revision, capped', async () => {
  const t = tools();
  const base = await t.read({ path: 'lib/billing/total.ts', rev: 'base', startLine: 2, endLine: 2 });
  assert.deepEqual(
    { ...base },
    {
      repo: 'acme/shop',
      path: 'lib/billing/total.ts',
      rev: spec.baseSha,
      startLine: 2,
      endLine: 2,
      text: '2\t  return items.length;',
      totalLines: 3,
      truncated: false,
    }
  );
  const long = await t.read({ path: 'lib/billing/long.ts', rev: 'head' });
  assert.equal(long.endLine, READ_LINE_LIMIT);
  assert.equal(long.truncated, true);
  assert.equal(long.text.split('\n').length, READ_LINE_LIMIT);
  await assert.rejects(t.read({ path: 'missing.ts', rev: 'head' }), refused(/No file/));
  await assert.rejects(t.read({ path: 'lib/billing', rev: 'head' }), refused(/is a folder/));
  await assert.rejects(t.read({ path: '../outside', rev: 'head' }), refused(/inside the repository/));
  await assert.rejects(t.read({ path: 'README.md', rev: 'head', startLine: 9 }), refused(/has 1 lines/));
});

void test('list shows a folder at a revision', async () => {
  const t = tools();
  const root = await t.list({ dir: '', rev: 'head' });
  assert.deepEqual(
    root.entries.map((entry) => [entry.path, entry.type]),
    [
      ['README.md', 'file'],
      ['lib', 'dir'],
      ['tests', 'dir'],
    ]
  );
  const billing = await t.list({ dir: 'lib/billing', rev: 'head' });
  assert.ok(billing.entries.some((entry) => entry.path === 'lib/billing/total.ts' && entry.rev === spec.headSha));
  await assert.rejects(t.list({ dir: 'nope', rev: 'head' }), refused(/No folder/));
});

void test('references keep real calls named exactly the symbol: no comments, strings or look-alike names', async () => {
  const result = await tools().references({ symbol: 'computeTotal', rev: 'head' });
  const caller = result.references.filter((ref) => ref.path === 'lib/billing/caller.ts');
  // Line 6 has two calls (a plain one and a member one); lines 1, 3 and 5 are a comment, a string and computeTotals.
  assert.deepEqual(
    caller.map((ref) => [ref.startLine, ref.kind]),
    [[6, 'call']]
  );
  assert.equal(caller[0].text.trim(), 'return computeTotal(items) + helper.computeTotal(items);');
  assert.ok(!result.references.some((ref) => ref.path === 'lib/other/elsewhere.ts'), 'outside the touched folder');
  assert.deepEqual(result.unchecked, ['lib/billing/notes.md'], 'a Markdown file is not parsed, so not listed');
  await assert.rejects(tools().references({ symbol: 'a b', rev: 'head' }), refused(/one identifier/));
  const whole = await tools().references({ symbol: 'computeTotal', rev: 'head', wholeRepo: true });
  assert.ok(whole.references.some((ref) => ref.path === 'lib/other/elsewhere.ts'));
});

void test('tests_for finds references in test files, including the top-level test folder', async () => {
  const result = await tools().tests_for({ symbol: 'computeTotal', rev: 'base' });
  assert.deepEqual(
    result.references.map((ref) => [ref.path, ref.startLine]),
    [
      ['lib/billing/total.test.ts', 1],
      ['tests/total.test.ts', 2],
    ]
  );
  assert.ok(result.scope.includes('tests'));
  assert.ok(isTestPath('src/__tests__/a.ts') && isTestPath('pkg/a_test.go') && isTestPath('test_a.py'));
  assert.ok(!isTestPath('lib/billing/total.ts') && !isTestPath('lib/contest/a.ts'));
});

void test('large outputs are refused for research, never with the conflict error; only the early blob check is free', async () => {
  const signal = new AbortController().signal;
  const tight = createResearchTools({
    spec,
    // A tiny output allowance for git grep only.
    git: (args, options) =>
      runStoreGit(dir, args, signal, { ...options, ...(args[0] === 'grep' ? { maxBytes: 200 } : {}) }),
    references,
  });
  await assert.rejects(
    tight.search({ pattern: 'marker', rev: 'head' }),
    (error: unknown) =>
      error instanceof ResearchToolError &&
      !error.uncharged &&
      error.message === 'Too many matches; narrow the pattern or paths.'
  );
  const few = createResearchTools({
    spec,
    git: (args, options) => runStoreGit(dir, args, signal, options),
    references,
    limits: { blobs: 3 },
  });
  await assert.rejects(
    few.search({ pattern: 'x', rev: 'head', wholeRepo: true }),
    (error: unknown) =>
      error instanceof ResearchToolError && error.uncharged && /more than the 3 files/.test(error.message)
  );
  // tests_for's default scope is larger than the limit, but only its test files count: both are searched.
  const found = await few.tests_for({ symbol: 'computeTotal', rev: 'base' });
  assert.deepEqual(
    found.references.map((ref) => ref.path),
    ['lib/billing/total.test.ts', 'tests/total.test.ts']
  );
  assert.equal(found.truncated, false);
});

void test('tests_for searches at most the blob limit of test files, and says so', async () => {
  const one = createResearchTools({
    spec,
    git: (args, options) => runStoreGit(dir, args, new AbortController().signal, options),
    references,
    limits: { blobs: 1 },
  });
  const found = await one.tests_for({ symbol: 'computeTotal', rev: 'base' });
  assert.deepEqual(
    found.references.map((ref) => ref.path),
    ['lib/billing/total.test.ts']
  );
  assert.equal(found.truncated, true);
  assert.match(found.note ?? '', /first 1 test files in scope; pass paths/);
});

void test('references stop at the reference limit', async () => {
  const capped = createResearchTools({
    spec,
    git: (args, options) => runStoreGit(dir, args, new AbortController().signal, options),
    references,
    limits: { references: 1 },
  });
  const result = await capped.references({ symbol: 'computeTotal', rev: 'head', wholeRepo: true });
  assert.equal(result.references.length, 1);
  assert.equal(result.truncated, true);
});

void test('search caps matches per file with -m on Git 2.38 and later, and while parsing before it', async () => {
  for (const version of [
    [2, 38],
    [2, 30],
  ] as [number, number][]) {
    const calls: string[][] = [];
    const t = createResearchTools({
      spec,
      git: (args, options) => {
        calls.push(args);
        return runStoreGit(dir, args, new AbortController().signal, options);
      },
      references,
      gitVersion: () => Promise.resolve(version),
    });
    const found = await t.search({ pattern: 'line', rev: 'base', paths: ['lib/billing/long.ts'] });
    const grep = calls.find((args) => args[0] === 'grep');
    assert.equal(grep?.includes('-m'), version[1] >= 38, version.join('.'));
    assert.equal(found.matches.length, 20, version.join('.'));
    assert.deepEqual(
      found.matches.map((match) => match.startLine),
      Array.from({ length: 20 }, (_, i) => i + 1)
    );
  }
});

void test('a tests listing past its byte cap is searched as far as it got, with a note', async () => {
  // The cap falls inside the entry after lib/billing/total.test.ts: that test is listed whole, tests/ is not.
  const listing = (await exec('git', ['ls-tree', '-r', '-z', spec.baseSha, 'lib/billing', 'tests'], { cwd: dir }))
    .stdout;
  const end =
    listing.indexOf('lib/billing/total.test.ts') +
    listing.slice(listing.indexOf('lib/billing/total.test.ts')).indexOf('\0') +
    1;
  const cut = createResearchTools({
    spec,
    git: (args, options) =>
      runStoreGit(
        dir,
        args,
        new AbortController().signal,
        args[0] === 'ls-tree' && args[1] === '-r' ? { ...options, maxBytes: end + 10 } : options
      ),
    references,
  });
  const found = await cut.tests_for({ symbol: 'computeTotal', rev: 'base' });
  assert.deepEqual(
    found.references.map((ref) => ref.path),
    ['lib/billing/total.test.ts']
  );
  assert.equal(found.truncated, true);
  assert.match(found.note ?? '', /test files in scope; pass paths/);
});
