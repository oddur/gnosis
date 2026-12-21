import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import * as TreeSitter from 'web-tree-sitter';
import { createSyntaxEngine } from '../lib/syntax-scope';
import { createGraphAnalyzer } from '../lib/dependency-graph-analyzer';
import {
  buildDependencyGraph,
  dependencyDiagrams,
  dependencyGraphKey,
  dirname,
  newCycles,
  readDependencyGraphRequest,
  type DependencyGraph,
  type DependencyGraphRequest,
  type GraphEdge,
  type GraphView,
} from '../lib/dependency-graph';
import type { FileFacts } from '../lib/dependency-graph-facts';
import { createDependencyGraphService, type GraphSources } from '../src/dependency-graph-service';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { SNAPSHOT_LIMITS, validateExplanationSnapshot } from '../lib/explanation-snapshot';
import { exportFixtureReview } from './fixtures/explanation-export';
import { dependencyGraphFixture } from './fixtures/dependency-graph';
import { reviewGraphRequest, snapshotGraphRequest } from '../lib/dependency-graph-cache';
import { dependencyMermaid } from '../lib/dependency-graph-display';
import { MAX_FILE_CALLS } from '../lib/dependency-graph-facts';
import type { PrChanges } from '../lib/pr-changes';
import type { ReviewGuide } from '../lib/types';

/**
 * The dependency and call-graph diff (lib/dependency-graph.ts) on synthetic multi-file PRs in TypeScript, Python, Go
 * and Rust, parsed with the real tree-sitter grammars through the service the app runs (src/dependency-graph-service.ts),
 * with the files read from memory. Each PR changes an import, moves a function between files, closes a new import
 * cycle and makes a call ambiguous.
 */
const assets = path.resolve(__dirname, '../src/assets/tree-sitter');
const engine = createSyntaxEngine(TreeSitter, {
  runtime: async () => new Uint8Array(await fs.readFile(require.resolve('web-tree-sitter/web-tree-sitter.wasm'))),
  grammar: async (language) => new Uint8Array(await fs.readFile(path.join(assets, `${language}.wasm`))),
  tags: (name) => fs.readFile(path.join(assets, `${name}-tags.scm`), 'utf8'),
});
const analyzer = createGraphAnalyzer(engine);

/** A PR between two trees held in memory: its file list, and sources that count their reads. */
function memoryPr(base: Record<string, string>, head: Record<string, string>, headSha = 'head1') {
  const files = [...new Set([...Object.keys(base), ...Object.keys(head)])]
    .sort()
    .flatMap((file) => {
      if (!(file in base)) return [{ path: file, status: 'added' }];
      if (!(file in head)) return [{ path: file, status: 'removed' }];
      return base[file] === head[file] ? [] : [{ path: file, status: 'modified' }];
    });
  const counts = { reads: 0, lists: 0 };
  const sources: GraphSources = {
    key: 'memory',
    list: (folder) => {
      counts.lists++;
      const entries = Object.keys(base).filter((file) => dirname(file) === folder).map((file) => ({ path: file }));
      return Promise.resolve(entries.length ? entries : undefined);
    },
    readBase: (file) => {
      counts.reads++;
      return Promise.resolve(base[file] ?? null);
    },
    readHead: (file) => {
      counts.reads++;
      return Promise.resolve(head[file] ?? null);
    },
  };
  const request: DependencyGraphRequest = { url: 'https://github.com/acme/app/pull/7', baseSha: 'base1', headSha, files };
  return { request, sources, counts };
}

const edges = (view: GraphView, status: GraphEdge['status']) =>
  view.edges
    .filter((edge) => edge.status === status)
    .map((edge) => `${edge.from} -> ${edge.to}`)
    .sort();
const node = (view: GraphView, id: string) => view.nodes.find((n) => n.id === id);

async function graphOf(base: Record<string, string>, head: Record<string, string>): Promise<DependencyGraph> {
  const { request, sources } = memoryPr(base, head);
  return createDependencyGraphService({ analyzer }).graph(request, sources);
}

/** The four checks every language's fixture makes, with its own paths. */
function assertFixture(
  graph: DependencyGraph,
  ids: { a: string; b: string; c: string; main: string; formatOld: string; formatNew: string; run: string; again: string; helper: RegExp }
) {
  // An added and a removed import.
  assert.deepEqual(edges(graph.modules, 'removed'), [`${ids.a} -> ${ids.b}`], 'the removed import');
  assert.deepEqual(edges(graph.modules, 'added'), [`${ids.a} -> ${ids.c}`, `${ids.c} -> ${ids.a}`].sort(), 'the added imports');
  // A new cycle, through the new edges.
  assert.equal(graph.cycles.length, 1, 'one new cycle');
  assert.equal(graph.cycles[0].length, 3, 'a → c → a');
  assert.equal(graph.cycles[0][0], graph.cycles[0][2]);
  assert.ok(graph.modules.edges.filter((edge) => edge.cycle).length >= 2, 'the cycle edges are marked');
  // The moved function keeps its node: its caller's edge is unchanged, and the node says where it came from.
  const moved = node(graph.calls, ids.formatNew);
  assert.equal(moved?.status, 'moved', `the moved function: ${JSON.stringify(graph.calls.nodes)}`);
  assert.equal(moved.movedFrom, path.basename(ids.formatOld.split('#')[0]));
  assert.ok(graph.calls.edges.some((edge) => edge.from === ids.main && edge.to === ids.formatNew && edge.status === 'unchanged'), `the call to the moved function: ${JSON.stringify(graph.calls.edges)}`);
  assert.ok(!graph.calls.nodes.some((n) => n.id === ids.formatOld), 'no node is left at the old place');
  assert.equal(graph.stats.movedBetweenFiles, 1);
  assert.equal(graph.overview, true, 'a move between files shows in the overview');
  // New calls.
  assert.ok(edges(graph.calls, 'added').includes(`${ids.again} -> ${ids.run}`), `the new call: ${JSON.stringify(edges(graph.calls, 'added'))}`);
  // The ambiguous name is dropped: no edge reaches a helper on the head side.
  assert.ok(!graph.calls.edges.some((edge) => edge.status !== 'removed' && ids.helper.test(edge.to)), `no ambiguous edge: ${JSON.stringify(graph.calls.edges)}`);
  assert.ok(graph.stats.ambiguousCalls >= 1, 'the ambiguous call is counted');
}

const TS_FORMAT = `export function formatTotal(items: number[]): string {
  let total = 0;
  for (const item of items) {
    if (item > 0) total += item * 2;
    else total -= item;
  }
  const label = total > 100 ? 'large' : 'small';
  return \`\${label}: \${total.toFixed(2)} across \${items.length} items\`;
}
`;

void test('TypeScript: an added and a removed import, a moved function, a new cycle and an ambiguous call', async () => {
  const graph = await graphOf(
    {
      'src/a.ts': `import { formatTotal } from './b';\n\nexport function main(items: number[]): string {\n  helper();\n  return formatTotal(items);\n}\n\nfunction helper(): void {}\n`,
      'src/b.ts': `${TS_FORMAT}\nexport function keep(): number {\n  return 1;\n}\n`,
      'src/c.ts': `export function helper(): void {}\n`,
    },
    {
      'src/a.ts': `import { formatTotal, helper } from './c';\n\nexport function main(items: number[]): string {\n  helper();\n  return formatTotal(items);\n}\n\nfunction helper(): void {}\n\nexport function run(): string {\n  return main([1, 2, 3]);\n}\n`,
      'src/b.ts': `export function keep(): number {\n  return 1;\n}\n`,
      'src/c.ts': `import { run } from './a';\n\nexport function helper(): void {}\n\n${TS_FORMAT}\nexport function again(): string {\n  return run();\n}\n`,
    }
  );
  assertFixture(graph, {
    a: 'src/a.ts',
    b: 'src/b.ts',
    c: 'src/c.ts',
    main: 'src/a.ts#main',
    formatOld: 'src/b.ts#formatTotal',
    formatNew: 'src/c.ts#formatTotal',
    run: 'src/a.ts#run',
    again: 'src/c.ts#again',
    helper: /#helper$/,
  });
  assert.deepEqual(graph.languages, ['typescript']);
});

const PY_FORMAT = `def format_total(items):
    total = 0
    for item in items:
        if item > 0:
            total += item * 2
        else:
            total -= item
    label = "large" if total > 100 else "small"
    return f"{label}: {total} across {len(items)} items"
`;

void test('Python: an added and a removed import, a moved function, a new cycle and an ambiguous call', async () => {
  const graph = await graphOf(
    {
      'pkg/__init__.py': '',
      'pkg/a.py': `from .b import format_total\n\n\ndef main(items):\n    helper()\n    return format_total(items)\n\n\ndef helper():\n    return None\n`,
      'pkg/b.py': `${PY_FORMAT}\n\ndef keep():\n    return 1\n`,
      'pkg/c.py': `def helper():\n    return None\n`,
    },
    {
      'pkg/__init__.py': '',
      'pkg/a.py': `from .c import format_total, helper\n\n\ndef main(items):\n    helper()\n    return format_total(items)\n\n\ndef helper():\n    return None\n\n\ndef run():\n    return main([1, 2, 3])\n`,
      'pkg/b.py': `def keep():\n    return 1\n`,
      'pkg/c.py': `from .a import run\n\n\ndef helper():\n    return None\n\n\n${PY_FORMAT}\n\ndef again():\n    return run()\n`,
    }
  );
  assertFixture(graph, {
    a: 'pkg/a.py',
    b: 'pkg/b.py',
    c: 'pkg/c.py',
    main: 'pkg/a.py#main',
    formatOld: 'pkg/b.py#format_total',
    formatNew: 'pkg/c.py#format_total',
    run: 'pkg/a.py#run',
    again: 'pkg/c.py#again',
    helper: /#helper$/,
  });
});

const GO_FORMAT = `func FormatTotal(items []int) string {
	total := 0
	for _, item := range items {
		if item > 0 {
			total += item * 2
		} else {
			total -= item
		}
	}
	label := "small"
	if total > 100 {
		label = "large"
	}
	return fmt.Sprintf("%s: %d across %d items", label, total, len(items))
}
`;

void test('Go: packages by go.mod, a moved function, a new package cycle and an ambiguous call', async () => {
  const shared = {
    'go.mod': 'module example.com/m\n\ngo 1.22\n',
    'app/open_linux.go': 'package app\n\nfunc open() {}\n',
    'app/open_darwin.go': 'package app\n\nfunc open() {}\n',
  };
  const graph = await graphOf(
    {
      ...shared,
      'app/app.go': `package app\n\nimport "example.com/m/store"\n\nfunc Main(items []int) string {\n\treturn store.FormatTotal(items)\n}\n`,
      'store/store.go': `package store\n\nimport "fmt"\n\n${GO_FORMAT}\nfunc Keep() int {\n\treturn 1\n}\n`,
      'cache/cache.go': `package cache\n\nfunc Helper() {}\n`,
    },
    {
      ...shared,
      'app/app.go': `package app\n\nimport "example.com/m/cache"\n\nfunc Main(items []int) string {\n\topen()\n\treturn cache.FormatTotal(items)\n}\n\nfunc Run() string {\n\treturn Main([]int{1, 2, 3})\n}\n`,
      'store/store.go': `package store\n\nfunc Keep() int {\n\treturn 1\n}\n`,
      'cache/cache.go': `package cache\n\nimport (\n\t"fmt"\n\n\t"example.com/m/app"\n)\n\nfunc Helper() {}\n\n${GO_FORMAT}\nfunc Again() string {\n\treturn app.Run()\n}\n`,
    }
  );
  assertFixture(graph, {
    a: 'app/',
    b: 'store/',
    c: 'cache/',
    main: 'app/app.go#Main',
    formatOld: 'store/store.go#FormatTotal',
    formatNew: 'cache/cache.go#FormatTotal',
    run: 'app/app.go#Run',
    again: 'cache/cache.go#Again',
    helper: /#open$/,
  });
  // The package's other files were read: `open` is defined twice in it.
  assert.equal(node(graph.modules, 'app/')?.label, 'app');
});

const RS_FORMAT = `pub fn format_total(items: &[i64]) -> String {
    let mut total = 0;
    for item in items {
        if *item > 0 { total += item * 2; } else { total -= item; }
    }
    let label = if total > 100 { "large" } else { "small" };
    format!("{}: {} across {} items", label, total, items.len())
}
`;

void test('Rust: crate paths, a moved function, a new cycle and an ambiguous call', async () => {
  const lib = 'pub mod a;\npub mod b;\npub mod c;\n';
  const graph = await graphOf(
    {
      'src/lib.rs': lib,
      'src/a.rs': `use crate::b::format_total;\n\npub fn main(items: &[i64]) -> String {\n    helper();\n    format_total(items)\n}\n\nfn helper() {}\n`,
      'src/b.rs': `${RS_FORMAT}\npub fn keep() -> i64 {\n    1\n}\n`,
      'src/c.rs': `pub fn helper() {}\n`,
    },
    {
      'src/lib.rs': lib,
      'src/a.rs': `use crate::c::{format_total, helper};\n\npub fn main(items: &[i64]) -> String {\n    helper();\n    format_total(items)\n}\n\nfn helper() {}\n\npub fn run() -> String {\n    main(&[1, 2, 3])\n}\n`,
      'src/b.rs': `pub fn keep() -> i64 {\n    1\n}\n`,
      'src/c.rs': `use crate::a::run;\n\npub fn helper() {}\n\n${RS_FORMAT}\npub fn again() -> String {\n    run()\n}\n`,
    }
  );
  assertFixture(graph, {
    a: 'src/a.rs',
    b: 'src/b.rs',
    c: 'src/c.rs',
    main: 'src/a.rs#main',
    formatOld: 'src/b.rs#format_total',
    formatNew: 'src/c.rs#format_total',
    run: 'src/a.rs#run',
    again: 'src/c.rs#again',
    helper: /#helper$/,
  });
});

void test('an import from outside the repository and an instance call stay out', async () => {
  const graph = await graphOf(
    { 'src/a.ts': `export function main(): void {}\n`, 'src/b.ts': 'export function load(): number {\n  return 1;\n}\n' },
    {
      'src/a.ts': `import { readFile } from 'node:fs';\nimport { load } from './b';\n\nexport function main(store: { save(): void }): void {\n  readFile('x', () => {});\n  store.save();\n  load();\n}\n`,
      'src/b.ts': 'export function load(): number {\n  return 1;\n}\n',
    }
  );
  assert.deepEqual(edges(graph.modules, 'added'), ['src/a.ts -> src/b.ts']);
  assert.deepEqual(edges(graph.calls, 'added'), ['src/a.ts#main -> src/b.ts#load']);
  assert.equal(node(graph.calls, 'src/b.ts#load')?.status, 'context', 'defined at the base too: not new');
  assert.equal(graph.overview, false, 'one file changed its imports, and nothing moved');
});

void test('a file that does not parse on one side counts on neither', async () => {
  const graph = await graphOf(
    { 'src/a.ts': `import { b } from './b';\nexport function main() {\n  b();\n}\n`, 'src/b.ts': 'export function b() {}\n', 'src/c.ts': 'export function c() {}\n' },
    { 'src/a.ts': `import { c } from './c';\nexport function main( {\n  c();\n`, 'src/b.ts': 'export function b() {}\n', 'src/c.ts': 'export function c() {}\n' }
  );
  assert.deepEqual(edges(graph.modules, 'added'), []);
  assert.deepEqual(edges(graph.modules, 'removed'), []);
  assert.ok(graph.notes.some((note) => /syntax errors/.test(note)), JSON.stringify(graph.notes));
});

// ── Pure parts ──────────────────────────────────────────────────────────────

const facts = (imports: string[], definitions: FileFacts['definitions'] = [], calls: FileFacts['calls'] = []): FileFacts => ({
  imports: imports.map((module, i) => ({ module, names: [], line: i + 1 })),
  definitions,
  calls,
});

void test('caps: the changed part first, then one hop of context, and a note on what was left out', () => {
  // A chain of 100 files; the PR makes each of the first 60 import one more file.
  const count = 100;
  const paths = Array.from({ length: count }, (_, i) => `src/m${String(i).padStart(3, '0')}.ts`);
  const name = (i: number) => `./m${String(i).padStart(3, '0')}`;
  const changed = paths.slice(0, 60).map((file, i) => ({
    path: file,
    status: 'modified',
    language: 'typescript' as const,
    before: facts([name(i + 1)]),
    after: facts([name(i + 1), name((i + 2) % count)]),
  }));
  const neighbours = paths.slice(60).map((file, i) => ({ path: file, language: 'typescript' as const, facts: facts([name(60 + i + 1 < count ? 60 + i + 1 : 0)]) }));
  const graph = buildDependencyGraph({ changed, neighbours, files: { base: paths, head: paths } });
  assert.equal(graph.modules.nodes.length, 40, 'the module cap');
  assert.ok(graph.modules.omitted.nodes > 0);
  assert.ok(graph.modules.omitted.edges > 0);
  assert.equal(graph.modules.added, 60, 'counts are of the whole graph');
  assert.ok(graph.notes.some((note) => /Showing 40 modules \(the cap is 40\)/.test(note)), JSON.stringify(graph.notes));
  // Every node shown has a changed edge: the changed part fills the cap before context.
  for (const shown of graph.modules.nodes)
    assert.ok(graph.modules.edges.some((edge) => edge.status === 'added' && (edge.from === shown.id || edge.to === shown.id)), shown.id);

  // A smaller change keeps one hop of unchanged context around it.
  const small = buildDependencyGraph({
    changed: [{ path: paths[0], status: 'modified', language: 'typescript', before: facts([name(1)]), after: facts([name(1), name(5)]) }],
    neighbours: paths.slice(1, 10).map((file, i) => ({ path: file, language: 'typescript' as const, facts: facts([name(i + 2)]) })),
    files: { base: paths, head: paths },
    caps: { modules: 4 },
  });
  assert.deepEqual(edges(small.modules, 'added'), ['src/m000.ts -> src/m005.ts']);
  assert.ok(small.modules.nodes.length <= 4);
  assert.ok(small.modules.edges.some((edge) => edge.status === 'unchanged'), 'context edges');
});

void test('caps: the call graph stops at the function cap', () => {
  const definitions = Array.from({ length: 80 }, (_, i) => ({ kind: 'function' as const, name: `f${i}`, qualified: `f${i}`, label: `f${i}()`, start: i * 3 + 1, end: i * 3 + 3 }));
  const calls = definitions.slice(0, 79).map((d, i) => ({ line: d.start + 1, name: `f${i + 1}` }));
  const graph = buildDependencyGraph({
    changed: [{ path: 'src/a.ts', status: 'modified', language: 'typescript', before: facts([], definitions, []), after: facts([], definitions, calls) }],
    neighbours: [],
    files: { base: ['src/a.ts'], head: ['src/a.ts'] },
  });
  assert.equal(graph.calls.added, 79);
  assert.equal(graph.calls.nodes.length, 60);
  assert.ok(graph.notes.some((note) => /Showing 60 functions/.test(note)));
});

void test('only cycles the base did not have are new', () => {
  const map = (pairs: [string, string][]) => {
    const out = new Map<string, Set<string>>();
    for (const [from, to] of pairs) out.set(from, new Set([...(out.get(from) ?? []), to]));
    return out;
  };
  assert.deepEqual(newCycles(map([['a', 'b'], ['b', 'a']]), map([['a', 'b'], ['b', 'a'], ['b', 'c']])), []);
  assert.deepEqual(newCycles(map([['a', 'b'], ['b', 'c']]), map([['a', 'b'], ['b', 'c'], ['c', 'a']])), [['c', 'a', 'b', 'c']]);
  // Two old cycles joined into one is new.
  assert.equal(newCycles(map([['a', 'b'], ['b', 'a'], ['c', 'd'], ['d', 'c']]), map([['a', 'b'], ['b', 'a'], ['c', 'd'], ['d', 'c'], ['b', 'c'], ['d', 'a']])).length, 1);
});

void test('the Mermaid source marks new and removed edges without colour, and links nodes to code', async () => {
  const graph = await graphOf(
    { 'src/a.ts': `import { b } from './b';\nexport function main() {\n  b();\n}\n`, 'src/b.ts': 'export function b() {}\n', 'src/c.ts': 'export function c() {}\n' },
    { 'src/a.ts': `import { c } from './c';\nexport function main() {\n  c();\n}\n`, 'src/b.ts': 'export function b() {}\n', 'src/c.ts': 'export function c() {}\n' }
  );
  const { source, links } = dependencyMermaid({ view: 'modules', nodes: graph.modules.nodes, edges: graph.modules.edges });
  assert.match(source, /^flowchart LR/);
  assert.match(source, /==>\|added\|/);
  assert.match(source, /-\.->\|removed\|/);
  assert.match(source, /:::changed/);
  assert.match(source, /:::context/);
  assert.ok(links.some((link) => link.filePath === 'src/c.ts' && link.startLine === 1));
  const diagrams = dependencyDiagrams(graph);
  assert.deepEqual(diagrams.map((d) => d.id), ['dependencies-modules', 'dependencies-calls']);
  assert.ok(diagrams.every((d) => d.computed && d.kind === 'architecture'));
});

void test('one graph per base and head commit', async () => {
  const base = { 'src/a.ts': `import { b } from './b';\nexport function main() {\n  b();\n}\n`, 'src/b.ts': 'export function b() {}\n' };
  const head = { 'src/a.ts': `export function main() {}\n`, 'src/b.ts': 'export function b() {}\n' };
  const service = createDependencyGraphService({ analyzer });
  const first = memoryPr(base, head);
  const graph = await service.graph(first.request, first.sources);
  const reads = first.counts.reads;
  assert.ok(reads > 0);
  assert.equal(await service.graph({ ...first.request, files: [...first.request.files] }, first.sources), graph, 'the same commits: the kept graph');
  assert.equal(first.counts.reads, reads, 'nothing read again');
  assert.equal(service.computed(), 1);
  const next = memoryPr(base, head, 'head2');
  await service.graph(next.request, next.sources);
  assert.equal(service.computed(), 2, 'another head commit is built again');
});

void test('the request is checked as IPC delivers it', () => {
  assert.throws(() => readDependencyGraphRequest({ url: 'x', baseSha: 'a' }));
  assert.deepEqual(readDependencyGraphRequest({ url: 'u', baseSha: 'a', headSha: 'b', files: [{ path: 'a.ts', status: 'modified', extra: 1 }] }), {
    url: 'u',
    baseSha: 'a',
    headSha: 'b',
    files: [{ path: 'a.ts', status: 'modified' }],
  });
});

void test('the fixture PR: three files change their imports, a new cycle and a moved function show in the overview', () => {
  const graph = dependencyGraphFixture();
  assert.equal(graph.stats.importFiles, 3);
  assert.equal(graph.overview, true);
  assert.deepEqual(graph.cycles, [['deps/batch.ts', 'deps/dispatch.ts', 'deps/batch.ts']]);
  assert.equal(node(graph.calls, 'deps/batch.ts#sizeBatch')?.status, 'moved');
  assert.equal(node(graph.calls, 'deps/batch.ts#drain')?.status, 'added');
  assert.deepEqual(edges(graph.calls, 'removed'), ['deps/dispatch.ts#dispatch -> deps/worker.ts#work']);
  // One hop of context: worker.ts's unchanged import of queue.ts; queue.ts's own import of log.ts is two hops out.
  assert.ok(graph.modules.edges.some((edge) => edge.from === 'deps/worker.ts' && edge.to === 'deps/queue.ts' && edge.status === 'unchanged'));
  assert.equal(node(graph.modules, 'deps/log.ts'), undefined);
});

void test('an export carries the overview graph in both themes, marked built from the code', async () => {
  const diagrams = dependencyDiagrams(dependencyGraphFixture());
  const renderers: SnapshotRenderers = {
    mermaid: (_source, dark) => Promise.resolve(`<svg viewBox="0 0 10 10" data-theme="${dark ? 'dark' : 'light'}"><g class="node"></g></svg>`),
    theme: () => 'gnosis-github-dark',
    diff: (file) => Promise.resolve(file.hunks.map(() => '<pre data-diff=""><code></code></pre>')),
    dependencies: () => Promise.resolve(diagrams),
  };
  const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: 'test', now: new Date('2026-12-09T00:00:00Z') }, renderers);
  const shown = snapshot.overview?.diagrams ?? [];
  assert.deepEqual(shown.slice(0, 2).map((d) => d.id), ['dependencies-modules', 'dependencies-calls']);
  for (const diagram of shown.slice(0, 2)) {
    assert.equal(diagram.computed, true);
    assert.match(diagram.mermaid?.svg.light ?? '', /data-theme="light"/);
    assert.match(diagram.mermaid?.svg.dark ?? '', /data-theme="dark"/);
    assert.ok(diagram.links?.length, 'nodes link to code');
  }
  // The snapshot as a reader reads it back keeps the mark, within the place's diagram limit.
  const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(read.ok, read.ok ? '' : read.error);
  assert.equal(read.snapshot.overview?.diagrams[0].computed, true);
  assert.ok(read.snapshot.overview.diagrams.length <= SNAPSHOT_LIMITS.diagramsPerPlace);
});

// ── Review round 1 ──────────────────────────────────────────────────────────

void test('with no call changed, the call view starts from the changed files, so the Calls switch has a graph', async () => {
  const same = 'export function main() {\n  helper();\n}\n\nfunction helper() {}\n';
  const graph = await graphOf({ 'src/a.ts': same, 'src/b.ts': 'export const x = 1;\n' }, { 'src/a.ts': `// note\n${same}`, 'src/b.ts': 'export const x = 2;\n' });
  assert.equal(graph.calls.added + graph.calls.removed, 0);
  assert.deepEqual(edges(graph.calls, 'unchanged'), ['src/a.ts#main -> src/a.ts#helper']);
  assert.deepEqual(dependencyDiagrams(graph, { allCalls: true }).map((d) => d.id), ['dependencies-calls']);
  assert.equal(graph.overview, false, 'nothing to draw in the overview');
});

void test('an explanation reads its graph at the comparison base Changes uses, never the base tip', async () => {
  const review = { prUrl: 'https://github.com/acme/app/pull/7', baseSha: 'tip', headSha: 'head1', slides: [] } as unknown as ReviewGuide;
  const snapshot = (headSha: string) =>
    ({
      url: review.prUrl,
      comparisonBase: 'merge-base',
      metadata: { headSha, baseRepo: 'acme/app', headRepo: 'acme/app' },
      files: [{ path: 'src/a.ts', status: 'modified' }],
    }) as unknown as PrChanges;
  const asked: string[] = [];
  const request = await reviewGraphRequest(review, (revision) => {
    asked.push(`${revision.baseSha}..${revision.headSha}`);
    return Promise.resolve(snapshot('head1'));
  });
  assert.deepEqual(asked, ['tip..head1']);
  assert.equal(request?.baseSha, 'merge-base');
  assert.equal(dependencyGraphKey(request), dependencyGraphKey(snapshotGraphRequest(snapshot('head1'))), 'one key with Changes');
  assert.equal(await reviewGraphRequest(review, () => Promise.resolve(snapshot('head2'))), undefined, 'a list for another head is not used');
  assert.equal(await reviewGraphRequest({ ...review, prUrl: 'local:/tmp/w#worktree' }, () => Promise.resolve(snapshot('head1'))), undefined);
});

void test('an unread changed file fails its family in the move match', async () => {
  const before = `${TS_FORMAT}\nexport function keep(): number {\n  return 1;\n}\n`;
  const after = `export function keep(): number {\n  return 1;\n}\n`;
  const other = 'export function other(): number {\n  return 2;\n}\n';
  const target = `${other}\n${TS_FORMAT}`;
  const local = createGraphAnalyzer(engine);
  await local.facts(
    [
      { key: 'b0', language: 'typescript', text: before },
      { key: 'b1', language: 'typescript', text: after },
      { key: 'c0', language: 'typescript', text: other },
      { key: 'c1', language: 'typescript', text: target },
    ],
    10_000
  );
  const refs = [
    { path: 'src/b.ts', status: 'modified', language: 'typescript' as const, before: 'b0', after: 'b1' },
    { path: 'src/c.ts', status: 'modified', language: 'typescript' as const, before: 'c0', after: 'c1' },
  ];
  assert.equal((await local.moves(refs)).length, 1, 'the move, with every file read');
  assert.deepEqual(await local.moves([...refs, { path: 'src/d.ts', status: 'modified', language: 'typescript', unread: true }]), [], 'an unread file could hold a rival');
  // Past the file cap, a changed file counts as unread too.
  const { request, sources } = memoryPr(
    { 'src/b.ts': before, 'src/c.ts': other, 'src/d.ts': 'export const d = 1;\n' },
    { 'src/b.ts': after, 'src/c.ts': target, 'src/d.ts': 'export const d = 2;\n' }
  );
  const capped = await createDependencyGraphService({ analyzer, caps: { changedFiles: 2 } }).graph(request, sources);
  assert.equal(capped.stats.movedBetweenFiles, 0);
});

void test('a copied file leaves its source in place', async () => {
  const base = { 'src/a.ts': `import { b } from './b';\nexport function main() {\n  b();\n}\n`, 'src/b.ts': 'export function b() {}\n' };
  const head = { ...base, 'src/d.ts': 'export function b() {}\n' };
  const { sources } = memoryPr(base, head);
  const request: DependencyGraphRequest = { url: 'u', baseSha: 'b', headSha: 'h', files: [{ path: 'src/d.ts', previousPath: 'src/b.ts', status: 'copied' }] };
  const graph = await createDependencyGraphService({ analyzer }).graph(request, sources);
  assert.deepEqual(edges(graph.modules, 'removed'), [], 'b.ts is still imported');
  assert.deepEqual(edges(graph.calls, 'removed'), []);
});

void test('a graph cut short is shown but not kept', async () => {
  let clock = 0;
  const service = createDependencyGraphService({ analyzer, caps: { budgetMs: 5 }, now: () => (clock += 10) });
  const { request, sources } = memoryPr({ 'src/a.ts': 'export function a() {}\n' }, { 'src/a.ts': 'export function a() {\n  a();\n}\n' });
  const graph = await service.graph(request, sources);
  assert.equal(graph.partial, true);
  assert.ok(graph.notes.some((note) => /Reading stopped/.test(note)));
  await service.graph(request, sources);
  assert.equal(service.computed(), 2, 'read again on the next open');
});

void test('a build whose parsed files were lost fails instead of drawing without them', async () => {
  const local = createGraphAnalyzer(engine);
  await assert.rejects(
    local.build({ changed: [{ path: 'src/a.ts', status: 'modified', language: 'typescript', before: 'gone', after: 'gone2' }], neighbours: [], files: { base: [], head: [] } }),
    /lost its parsed files/
  );
});

void test('require() imports are read past the call cap', async () => {
  const calls = Array.from({ length: MAX_FILE_CALLS + 5 }, (_, i) => `f${i}();`).join('\n');
  const facts = await engine.graphFacts('javascript', `${calls}\nconst b = require('./b');\n`);
  assert.equal(facts.calls.length, MAX_FILE_CALLS);
  assert.deepEqual(facts.imports.map((fact) => fact.module), ['./b']);
});

// ── Review round 2 ──────────────────────────────────────────────────────────

void test('a definition moved into a copied file is matched, the copy read as a new file', async () => {
  const before = `${TS_FORMAT}\nexport function keep(): number {\n  return 1;\n}\n`;
  const local = createGraphAnalyzer(engine);
  await local.facts(
    [
      { key: 'b0', language: 'typescript', text: before },
      { key: 'b1', language: 'typescript', text: 'export function keep(): number {\n  return 1;\n}\n' },
      { key: 'd1', language: 'typescript', text: `export function other(): number {\n  return 2;\n}\n\n${TS_FORMAT}` },
    ],
    10_000
  );
  const moves = await local.moves([
    { path: 'src/b.ts', status: 'modified', language: 'typescript', before: 'b0', after: 'b1' },
    { path: 'src/d.ts', previousPath: 'src/c.ts', status: 'copied', language: 'typescript', after: 'd1' },
  ]);
  assert.deepEqual(moves.map((move) => `${move.from.path} -> ${move.to.path}`), ['src/b.ts -> src/d.ts']);
});

void test('a neighbour is parsed with its own grammar, and a stylesheet import is never parsed', async () => {
  const asked: string[] = [];
  const spy: typeof analyzer = {
    ...analyzer,
    facts: (items, budgetMs) => {
      for (const item of items) asked.push(`${item.key.split('\u0000').pop()}:${item.language}`);
      return analyzer.facts(items, budgetMs);
    },
  };
  const view = 'export function View() {\n  return <div />;\n}\n';
  const { request, sources } = memoryPr(
    { 'src/a.ts': 'export function main() {}\n', 'src/view.tsx': view, 'src/style.css': 'a { color: red; }\n' },
    { 'src/a.ts': `import { View } from './view';\nimport './style.css';\n\nexport function main() {\n  View();\n}\n`, 'src/view.tsx': view, 'src/style.css': 'a { color: red; }\n' }
  );
  const graph = await createDependencyGraphService({ analyzer: spy }).graph(request, sources);
  assert.ok(asked.includes('src/view.tsx:tsx'), asked.join(', '));
  assert.ok(!asked.some((item) => item.startsWith('src/style.css')), asked.join(', '));
  assert.deepEqual(edges(graph.calls, 'added'), ['src/a.ts#main -> src/view.tsx#View']);
});

void test('a call left out counts once, however many times and on however many sides it is made', async () => {
  const text = `import { helper } from './c';\n\nexport function main() {\n  helper();\n  helper();\n}\n\nfunction helper() {}\n`;
  const graph = await graphOf(
    { 'src/a.ts': text, 'src/b.ts': 'export const x = 1;\n', 'src/c.ts': 'export function helper() {}\n' },
    { 'src/a.ts': `${text}// note\n`, 'src/b.ts': 'export const x = 2;\n', 'src/c.ts': 'export function helper() {}\n' }
  );
  assert.equal(graph.stats.ambiguousCalls, 1);
});
