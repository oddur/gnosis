import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GRAPH_CAPS,
  OVERVIEW_CAPS,
  dependencyDiagrams,
  isTestNode,
  overviewDependencyDiagrams,
  overviewView,
  withoutTests,
  type GraphEdge,
  type GraphNode,
  type GraphNodeStatus,
} from '../lib/dependency-graph';
import { changeList, changeSummary, displayGraph, edgeWords, summaryText } from '../lib/dependency-graph-display';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { validateExplanationSnapshot } from '../lib/explanation-snapshot';
import { exportFixtureReview } from './fixtures/explanation-export';
import { HUB_FILES, HUB_TEST_FILES, dependencyGraphFixture, hubGraphFixture } from './fixtures/dependency-graph';

/**
 * The Explanation overview's own view of the dependency graph (lib/dependency-graph.ts `overviewView`): only what
 * changed, without test files, hubs as notes, grouped by folder or a list when large; and the gate that puts it in the
 * overview. Changes' Dependencies view keeps the full view.
 */

type NodeMap = Map<string, Omit<GraphNode, 'id'>>;
const node = (map: NodeMap, id: string, status: GraphNodeStatus) =>
  map.set(id, { label: id.slice(id.lastIndexOf('/') + 1), detail: `${id.slice(0, id.lastIndexOf('/'))}/`, status });
const edge = (from: string, to: string, status: GraphEdge['status']): GraphEdge => ({ from, to, status });

/**
 * The real case's shape, numbers only: 40 modules (10 added, 12 changed, 18 context; 7 of them tests) and 195 edges
 * (54 added, 2 removed, 139 unchanged; 32 touch tests), five hubs with 19, 16, 15, 12 and 11 unchanged importers, most
 * new edges from new files importing the hubs. The overview should keep 56 changed edges → 30 outside tests → 12
 * without hub targets, with 12 nodes in 6 folders (4, 2, 2, 2, 1, 1).
 */
function realShape() {
  const nodes: NodeMap = new Map();
  const edges: GraphEdge[] = [];
  const hubs = [0, 1, 2, 3, 4].map((i) => `src/shared/hub${i}.ts`);
  const folders = ['a', 'a', 'a', 'a', 'b', 'b', 'c', 'c', 'd', 'd', 'e', 'f'];
  const ends = folders.map((folder, i) => `src/${folder}/e${i}.ts`);
  const tests = [0, 1, 2, 3, 4, 5, 6].map((i) => `tests/t${i}.test.ts`);
  const others = [0, 1, 2].map((i) => `src/other/o${i}.ts`);
  const context = Array.from({ length: 13 }, (_, i) => `src/ctx/c${i}.ts`);
  for (const id of hubs) node(nodes, id, 'context');
  ends.forEach((id, i) => node(nodes, id, i < 8 ? 'added' : 'changed'));
  tests.forEach((id, i) => node(nodes, id, i < 2 ? 'added' : 'changed'));
  for (const id of others) node(nodes, id, 'changed');
  for (const id of context) node(nodes, id, 'context');
  // 12 changed edges between the endpoints: 10 added, 2 removed.
  for (const [from, to] of [[0, 4], [1, 5], [2, 6], [3, 7], [4, 8], [5, 9], [6, 10], [7, 11], [0, 1], [2, 3]]) edges.push(edge(ends[from], ends[to], 'added'));
  edges.push(edge(ends[8], ends[9], 'removed'), edge(ends[10], ends[11], 'removed'));
  // 18 new imports of the hubs, from the 8 new files.
  for (let i = 0; i < 8; i++) edges.push(edge(ends[i], hubs[i % 5], 'added'), edge(ends[i], hubs[(i + 1) % 5], 'added'));
  edges.push(edge(ends[0], hubs[2], 'added'), edge(ends[1], hubs[3], 'added'));
  // 26 new imports from test files.
  const pool = [...ends, ...others, ...context];
  tests.forEach((id, j) => {
    for (let k = 0; k < (j < 6 ? 4 : 2); k++) edges.push(edge(id, pool[(j * 4 + k) % pool.length], 'added'));
  });
  // 73 unchanged imports of the hubs: 19, 16, 15, 12 and 11.
  const sources = [...others, ...context, ...ends.slice(8)];
  [19, 16, 15, 12, 11].forEach((degree, h) => {
    for (let i = 0; i < degree; i++) edges.push(edge(sources[(h + i) % sources.length], hubs[h], 'unchanged'));
  });
  // 6 unchanged imports from a test file, and 60 more unchanged ones between the rest.
  for (let j = 0; j < 6; j++) edges.push(edge(tests[6], context[j], 'unchanged'));
  const from = [...context, ...others];
  const seen = new Set(edges.map((e) => `${e.from}>${e.to}`));
  for (let i = 0, made = 0; made < 60; i++) {
    const e = edge(from[i % from.length], pool[(i * 5 + 1) % pool.length], 'unchanged');
    if (e.from === e.to || seen.has(`${e.from}>${e.to}`)) continue;
    seen.add(`${e.from}>${e.to}`);
    edges.push(e);
    made++;
  }
  return { nodes, edges, hubs, ends };
}

void test("the real case's shape: 56 changed edges, 30 outside tests, 12 drawn on 12 nodes in 6 folders, the rest as notes", () => {
  const { nodes, edges, hubs, ends } = realShape();
  // The input is the shape the coordinator measured.
  assert.equal(nodes.size, 40);
  assert.equal([...nodes.values()].filter((n) => n.status === 'added').length, 10);
  assert.equal([...nodes.values()].filter((n) => n.status === 'changed').length, 12);
  assert.equal([...nodes.keys()].filter(isTestNode).length, 7);
  assert.equal(edges.length, 195);
  assert.deepEqual(['added', 'removed', 'unchanged'].map((s) => edges.filter((e) => e.status === s).length), [54, 2, 139]);
  assert.equal(edges.filter((e) => isTestNode(e.from) || isTestNode(e.to)).length, 32);
  const unchangedIn = (id: string) => edges.filter((e) => e.to === id && e.status === 'unchanged').length;
  assert.deepEqual(hubs.map(unchangedIn), [19, 16, 15, 12, 11]);

  const view = overviewView(nodes, edges, 'modules');
  assert.equal(view.shape, 'graph', 'it draws, rather than falling back');
  assert.deepEqual(view.nodes.map((n) => n.id), [...ends].sort());
  assert.equal(view.edges.length, 12);
  assert.ok(view.edges.every((e) => e.status !== 'unchanged'), 'no unchanged edges');
  assert.ok(view.nodes.every((n) => !isTestNode(n.id) && !hubs.includes(n.id)), 'no tests and no hubs');
  const folders = new Map<string, number>();
  for (const n of view.nodes) folders.set(n.id.split('/')[1], (folders.get(n.id.split('/')[1]) ?? 0) + 1);
  assert.deepEqual([...folders.values()].sort((a, b) => b - a), [4, 2, 2, 2, 1, 1]);
  const display = displayGraph({ view: 'modules', nodes: view.nodes, edges: view.edges });
  assert.ok(display.nodes.length <= OVERVIEW_CAPS.nodes && display.edges.length <= OVERVIEW_CAPS.edges, 'within the cap');
  // The summary counts every change outside tests, the hub imports too: 28 new, 2 removed.
  assert.equal(view.counted.edges.length, 30);
  const summary = changeSummary({ view: 'modules', nodes: view.counted.nodes, edges: view.counted.edges });
  const imports = summary.find((part) => part.kind === 'imports');
  assert.deepEqual([imports?.added, imports?.removed], [28, 2]);
  // The notes: the tests left out, then each new file's hub imports.
  assert.equal(view.tests, 7);
  assert.equal(view.notes[0], '7 test files left out.');
  const hubNotes = view.notes.slice(1);
  assert.ok(hubNotes.length > 0 && hubNotes.length <= OVERVIEW_CAPS.hubNotes + 1);
  assert.match(hubNotes.join('\n'), /e0\.ts.*: also imports hub0\.ts, hub1\.ts, hub2\.ts \(new\)/);
  // Each new file's hub imports are named, or counted in the last line.
  const named = ends.slice(0, 8).filter((id) => hubNotes.some((note) => note.includes(id.slice(id.lastIndexOf('/') + 1))));
  const more = /^(\d+) more modules? /.exec(hubNotes.at(-1) ?? '');
  assert.equal(named.length + Number(more?.[1] ?? 0), 8, hubNotes.join('\n'));
});

void test('the hub fixture: the overview draws the three real changes; tests and hubs stay out, with a note for each', () => {
  const graph = hubGraphFixture();
  assert.equal(graph.overview, true);
  const view = graph.overviewViews.modules;
  assert.equal(view.shape, 'graph');
  assert.deepEqual(
    view.edges.map((e) => `${e.from} -> ${e.to} ${e.status}`),
    ['app/window.ts -> ui/theme.ts added', 'features/audio/player.ts -> features/network/service.ts added', 'features/launch/player.ts -> app/menu.ts removed']
  );
  assert.deepEqual(view.nodes.map((n) => n.id), ['app/menu.ts', 'app/window.ts', 'features/audio/player.ts', 'features/launch/player.ts', 'features/network/service.ts', 'ui/theme.ts']);
  assert.ok(view.nodes.every((n) => !isTestNode(n.id) && !HUB_FILES.includes(n.id)));
  assert.deepEqual(view.notes, ['2 test files left out.', 'audio/player.ts: also imports settings.ts (new).']);
  // The overview's diagram: its summary counts the hub import too, and carries the notes.
  const [modules, ...rest] = overviewDependencyDiagrams(graph);
  assert.equal(rest.length, 0, 'no call changed');
  assert.equal(modules.id, 'dependencies-modules');
  const data = modules.dependency;
  assert.ok(data);
  assert.equal(summaryText(changeSummary(data)), '7 modules · 3 imports +3 −1');
  assert.deepEqual(data.notes, view.notes);
  assert.equal(data.listOnly, undefined);
});

void test("Changes' full view is unchanged: the cap with context, tests and hubs drawn, and Show tests takes the tests out", () => {
  const graph = hubGraphFixture();
  assert.ok(graph.modules.nodes.length > OVERVIEW_CAPS.nodes && graph.modules.nodes.length <= GRAPH_CAPS.modules);
  assert.ok(graph.modules.edges.some((e) => e.status === 'unchanged'), 'unchanged context edges');
  assert.ok(graph.modules.nodes.some((n) => HUB_FILES.includes(n.id)), 'the hubs');
  assert.ok(graph.modules.nodes.some((n) => HUB_TEST_FILES.includes(n.id)), 'the tests');
  const full = dependencyDiagrams(graph)[0].dependency;
  assert.ok(full);
  assert.equal(full.nodes.length, graph.modules.nodes.length);
  assert.equal(full.summary, undefined, 'the summary is read from the picture');
  // The existing fixture's full view is the same as before: five modules with log.ts as context, 18 edges.
  const fixture = dependencyGraphFixture('', { legacy: true });
  assert.equal(fixture.modules.nodes.length, 17);
  assert.equal(fixture.modules.edges.length, 18);
  assert.ok(fixture.modules.nodes.some((n) => n.id === 'deps/log.ts' && n.status === 'context'));
  // Show tests off: no test node, and no edge to or from one.
  const shown = withoutTests(graph.modules);
  assert.ok(shown.nodes.length < graph.modules.nodes.length);
  assert.ok(shown.nodes.every((n) => !isTestNode(n.id)) && shown.edges.every((e) => !isTestNode(e.from) && !isTestNode(e.to)));
  assert.equal(shown.added, 3);
});

void test('a test-only import change puts no graph in the overview', () => {
  const graph = hubGraphFixture({ testsOnly: true });
  assert.ok(graph.stats.importFiles >= 3, 'three files changed their imports');
  assert.equal(graph.overview, false);
  assert.deepEqual(overviewDependencyDiagrams(graph), []);
  assert.deepEqual(graph.overviewViews.modules.notes, ['3 test files left out.']);
  // Changes still shows it.
  assert.ok(graph.modules.edges.some((e) => e.status === 'added'));
});

void test('a hub whose own imports changed is drawn, with the changed edges into it', () => {
  const nodes: NodeMap = new Map();
  const edges: GraphEdge[] = [];
  node(nodes, 'core/log.ts', 'changed');
  node(nodes, 'core/clock.ts', 'added');
  for (let i = 0; i < OVERVIEW_CAPS.hub; i++) {
    node(nodes, `app/m${i}.ts`, 'context');
    edges.push(edge(`app/m${i}.ts`, 'core/log.ts', 'unchanged'));
  }
  node(nodes, 'app/new.ts', 'added');
  edges.push(edge('app/new.ts', 'core/log.ts', 'added'));
  const quiet = overviewView(nodes, edges, 'modules');
  assert.deepEqual(quiet.edges, [], 'a hub: noted');
  assert.deepEqual(quiet.notes, ['new.ts: also imports log.ts (new).']);
  edges.push(edge('core/log.ts', 'core/clock.ts', 'added'));
  const drawn = overviewView(nodes, edges, 'modules');
  assert.deepEqual(drawn.edges.map((e) => `${e.from}>${e.to}`).sort(), ['app/new.ts>core/log.ts', 'core/log.ts>core/clock.ts']);
  assert.deepEqual(drawn.notes, []);
});

void test("a moved module keeps its edges, but a hub's unchanged import of it does not pull the hub in", () => {
  const nodes: NodeMap = new Map();
  const edges: GraphEdge[] = [];
  node(nodes, 'core/log.ts', 'context');
  for (let i = 0; i < OVERVIEW_CAPS.hub; i++) {
    node(nodes, `app/m${i}.ts`, 'context');
    edges.push(edge(`app/m${i}.ts`, 'core/log.ts', 'unchanged'));
  }
  nodes.set('core/format.ts', { label: 'format.ts', detail: 'core/', status: 'moved', movedFrom: 'util/format.ts' });
  node(nodes, 'app/new.ts', 'added');
  edges.push(edge('core/log.ts', 'core/format.ts', 'unchanged'), edge('app/m0.ts', 'core/format.ts', 'unchanged'), edge('app/new.ts', 'core/format.ts', 'added'));
  const view = overviewView(nodes, edges, 'modules');
  assert.deepEqual(view.nodes.map((n) => n.id), ['app/m0.ts', 'app/new.ts', 'core/format.ts']);
  assert.deepEqual(view.edges.map((e) => `${e.from}>${e.to}:${e.status}`), ['app/m0.ts>core/format.ts:unchanged', 'app/new.ts>core/format.ts:added']);
  // Drawn before and after the move.
  assert.equal(displayGraph({ view: 'modules', nodes: view.nodes, edges: view.edges }).nodes.length, 4);
});

/** `count` changed modules in each of `folders`, each importing the next folder's first module. */
function spread(folders: number, count: number) {
  const nodes: NodeMap = new Map();
  const edges: GraphEdge[] = [];
  for (let f = 0; f < folders; f++)
    for (let i = 0; i < count; i++) {
      node(nodes, `src/f${f}/m${i}.ts`, 'changed');
      node(nodes, `src/f${(f + 1) % folders}/m0.ts`, 'changed');
      edges.push(edge(`src/f${f}/m${i}.ts`, `src/f${(f + 1) % folders}/m0.ts`, 'added'));
    }
  return { nodes, edges };
}

void test('past the cap, modules group by folder: one node per folder with its count, edges joined with theirs', () => {
  const { nodes, edges } = spread(4, 6);
  const view = overviewView(nodes, edges, 'modules');
  assert.equal(view.shape, 'folders');
  assert.deepEqual(view.nodes.map((n) => [n.id, n.label, n.detail, n.status]), [
    ['folder:src/f0', 'f0/', 'src/ · 6 modules', 'changed'],
    ['folder:src/f1', 'f1/', 'src/ · 6 modules', 'changed'],
    ['folder:src/f2', 'f2/', 'src/ · 6 modules', 'changed'],
    ['folder:src/f3', 'f3/', 'src/ · 6 modules', 'changed'],
  ]);
  assert.deepEqual(view.edges.map((e) => [e.from, e.to, e.count]), [
    ['folder:src/f0', 'folder:src/f1', 6],
    ['folder:src/f1', 'folder:src/f2', 6],
    ['folder:src/f2', 'folder:src/f3', 6],
    ['folder:src/f3', 'folder:src/f0', 6],
  ]);
  assert.equal(view.notes[0], 'Grouped by folder: 24 modules in 4 folders.');
  // The edge says how many imports it joins, in the picture and the list.
  assert.equal(edgeWords(view.edges[0]), '6 added');
  assert.equal(changeList({ view: 'modules', nodes: view.nodes, edges: view.edges })[0].rows[0].note, '6 imports');
  // The summary still counts each module and import.
  assert.equal(summaryText(changeSummary({ view: 'modules', nodes: view.counted.nodes, edges: view.counted.edges })), '24 modules · 24 imports +24');
});

void test('still past the cap after grouping: no picture, the summary and the list', () => {
  const { nodes, edges } = spread(OVERVIEW_CAPS.nodes + 4, 1);
  const view = overviewView(nodes, edges, 'modules');
  assert.equal(view.shape, 'list');
  assert.equal(view.nodes.length, OVERVIEW_CAPS.nodes + 4, 'the list has every module');
  assert.match(view.notes[0], /^Too many changes to draw: 18 modules in 18 folders, as a list\.$/);
  const graph = { ...hubGraphFixture(), overviewViews: { modules: view, calls: hubGraphFixture().overviewViews.calls } };
  const [diagram] = overviewDependencyDiagrams(graph);
  assert.equal(diagram.dependency?.listOnly, true);
  assert.doesNotMatch(diagram.takeaway, /Thick arrows/, 'no legend for a list');
});

void test('an export carries the overview: its summary, notes and list-only mark, read back', async () => {
  const listed = overviewView(spread(OVERVIEW_CAPS.nodes + 4, 1).nodes, spread(OVERVIEW_CAPS.nodes + 4, 1).edges, 'modules');
  const hubs = hubGraphFixture();
  for (const graph of [hubs, { ...hubs, overviewViews: { ...hubs.overviewViews, modules: listed } }]) {
    const diagrams = overviewDependencyDiagrams(graph);
    const renderers: SnapshotRenderers = {
      mermaid: (_source, dark) => Promise.resolve(`<svg viewBox="0 0 10 10" data-theme="${dark ? 'dark' : 'light'}"><g class="node"></g></svg>`),
      theme: () => 'gnosis-github-dark',
      diff: (file) => Promise.resolve(file.hunks.map(() => '<pre data-diff=""><code></code></pre>')),
      dependencies: () => Promise.resolve(diagrams),
    };
    const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: 'test', now: new Date('2026-12-11T00:00:00Z') }, renderers);
    const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
    assert.ok(read.ok, read.ok ? '' : read.error);
    const modules = read.snapshot.overview?.diagrams.find((d) => d.id === 'dependencies-modules')?.dependency;
    assert.deepEqual(modules?.summary, diagrams[0].dependency?.summary);
    assert.deepEqual(modules?.notes, diagrams[0].dependency?.notes);
    assert.equal(modules?.listOnly, diagrams[0].dependency?.listOnly);
  }
});
