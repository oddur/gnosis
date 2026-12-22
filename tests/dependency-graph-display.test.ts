import assert from 'node:assert/strict';
import test from 'node:test';
import { dependencyDiagrams, type GraphEdge, type GraphNode } from '../lib/dependency-graph';
import {
  FOLD_MIN,
  LEGEND_LIMIT,
  MOVE_EDGE_MARK,
  changeList,
  changeSummary,
  dependencyMermaid,
  displayGraph,
  foldGroups,
  legendMarks,
  exportFoldable,
  EXPORT_FOLDS,
  mermaidIds,
  listText,
  summaryPartWords,
  summaryText,
  withMoves,
  type DependencyDiagramData,
  type ListGroup,
} from '../lib/dependency-graph-display';
import { outlineFlowchart } from '../lib/mermaid-diagram';
import { DIAGRAM_TOKENS, dependencyGraphClassDefs, prepareMermaid, roleClassDefs } from '../lib/diagram-theme';
import { buildExplanationSnapshot, type SnapshotRenderers } from '../lib/explanation-snapshot-build';
import { validateExplanationSnapshot } from '../lib/explanation-snapshot';
import { exportFixtureReview } from './fixtures/explanation-export';
import { dependencyGraphFixture, LEGACY_FILES } from './fixtures/dependency-graph';

/**
 * How the dependency graph shows its change (lib/dependency-graph-display.ts): the summary line, the moved nodes' old
 * places, the folds, the list and the legend, all from one display graph; the picture's change words
 * (lib/diagram-theme.ts); and the export's copy of a view with its folds drawn.
 */

const node = (id: string, status: GraphNode['status'], extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  label: id.slice(id.lastIndexOf('/') + 1),
  detail: id.includes('/') ? `${id.slice(0, id.lastIndexOf('/'))}/` : undefined,
  status,
  ...extra,
});
const edge = (from: string, to: string, status: GraphEdge['status'], extra: Partial<GraphEdge> = {}): GraphEdge => ({ from, to, status, ...extra });

const fixture = () => dependencyDiagrams(dependencyGraphFixture('', { legacy: true }));
const modulesOf = () => fixture().find((d) => d.id === 'dependencies-modules')?.dependency as DependencyDiagramData;
const callsOf = () => fixture().find((d) => d.id === 'dependencies-calls')?.dependency as DependencyDiagramData;

/** The list's nodes and edges, as the picture names them: each node's label, and each edge as `from -> to (status)`. */
function listShape(data: DependencyDiagramData, groups: ListGroup[]) {
  const nodes: string[] = [];
  const edges: string[] = [];
  for (const group of groups) {
    if (data.view === 'modules') nodes.push(group.id);
    for (const row of group.rows) {
      if (row.ref.includes('→')) edges.push(row.ref);
      else nodes.push(row.ref);
    }
  }
  return { nodes: nodes.sort(), edges: edges.sort() };
}

/** The picture's nodes and edges, by display id, read back from its Mermaid source. */
function pictureShape(data: DependencyDiagramData, open: ReadonlySet<string>) {
  const display = displayGraph(data, open);
  const { source } = dependencyMermaid(data, open);
  // Mermaid id → display id (lib/dependency-graph-display.ts mermaidIds).
  const ids = new Map([...mermaidIds(display.nodes)].map(([id, mermaid]) => [mermaid, id]));
  const nodes = outlineFlowchart(source).nodes.map((item) => ids.get(item.id) as string);
  const edges: string[] = [];
  for (const line of source.split('\n')) {
    const match = /^\s+(\w+) (==>|-\.->|-->)(?:\|([^|]*)\|)? (\w+)$/.exec(line);
    if (!match) continue;
    const moved = match[3] === 'before the move' || match[3] === 'after the move';
    // A move's edges are drawn neutral: dashed before the move, solid after it, never thick.
    if (match[3] === 'before the move') assert.equal(match[2], '-.->', `before the move is dashed: ${line}`);
    if (match[3] === 'after the move') assert.equal(match[2], '-->', `after the move is solid: ${line}`);
    const status = moved ? (match[3] === 'before the move' ? 'removed' : 'added') : match[2] === '==>' ? 'added' : match[2] === '-.->' ? 'removed' : 'unchanged';
    edges.push(`${ids.get(match[1])}→${ids.get(match[4])}:${status}${moved ? ':moved' : ''}`);
  }
  return { nodes: nodes.sort(), edges: edges.sort() };
}

const parts = (data: DependencyDiagramData) => changeSummary(data).map((part) => [part.kind, part.count, part.added, part.removed]);

void test('the summary line: each kind present with its signed change, then moves and new cycles', () => {
  assert.deepEqual(parts(modulesOf()), [
    ['modules', 5, 1, 12],
    ['imports', 5, 3, 13],
    ['cycles', 1, 0, 0],
  ]);
  assert.deepEqual(parts(callsOf()), [
    ['definitions', 4, 1, 0],
    ['calls', 4, 3, 1],
    ['moved', 1, 0, 0],
  ]);
  // The line shows a + only with an addition and a − only with a removal, and says both in words.
  const line = summaryText(changeSummary(modulesOf()));
  assert.ok(line.includes('+1') && line.includes('−12') && !line.includes('+0') && !line.includes('−0'));
  assert.ok(summaryPartWords(changeSummary(modulesOf())[1]).includes('13 removed'));
  // Only the kinds present: no moves, no cycles.
  const plain: DependencyDiagramData = { view: 'modules', nodes: [node('a.ts', 'changed'), node('b.ts', 'context')], edges: [edge('a.ts', 'b.ts', 'unchanged')] };
  assert.deepEqual(parts(plain), [
    ['modules', 2, 0, 0],
    ['imports', 1, 0, 0],
  ]);
  assert.deepEqual(changeSummary({ view: 'calls', nodes: [], edges: [] }), []);
});

void test('a moved node: its old place is drawn, the edges it had there removed and the ones it has now added', () => {
  const data: DependencyDiagramData = {
    view: 'calls',
    nodes: [node('b.ts#save', 'moved', { label: 'save()', detail: 'b.ts', movedFrom: 'a.ts' }), node('c.ts#main', 'context', { label: 'main()', detail: 'c.ts' })],
    edges: [edge('c.ts#main', 'b.ts#save', 'unchanged')],
  };
  const { nodes, edges } = withMoves(data);
  const ghost = nodes.find((item) => item.ghostOf === 'b.ts#save');
  assert.ok(ghost, 'the old place');
  assert.equal(ghost.status, 'removed');
  assert.equal(ghost.detail, 'a.ts');
  assert.deepEqual(
    edges.map((item) => `${item.from}→${item.to}:${item.status}${item.moved ? ':moved' : ''}`),
    [`c.ts#main→${ghost.id}:removed:moved`, 'c.ts#main→b.ts#save:added:moved']
  );
  const { source } = dependencyMermaid(data);
  assert.match(source, /m0[0-9a-z]+\["save\(\)<br\/>moved from a\.ts"\]:::changed/, 'the "moved from" note stays');
  assert.match(source, /-\.->\|before the move\|/);
  assert.match(source, /%% move\n\s+\w+ -->\|after the move\|/);
  assert.match(source, /%% move\n\s+\w+ -\.->\|before the move\|/);
  // A move-only change has no added or removed import to colour: its edges keep the line colour in both themes.
  for (const theme of ['light', 'dark'] as const) {
    const tokens = DIAGRAM_TOKENS[theme];
    const styles = prepareMermaid(source, 'architecture', tokens, theme === 'dark')
      .split('\n')
      .filter((line) => line.startsWith('linkStyle'));
    assert.deepEqual(styles, [], `${theme}: no success or danger link styles`);
  }
  assert.deepEqual(legendMarks(displayGraph(data)), ['edge-moved', 'node-moved']);
  // A move is counted as a move, not as an added and a removed call.
  assert.deepEqual(parts(data), [
    ['definitions', 2, 0, 0],
    ['calls', 1, 0, 0],
    ['moved', 1, 0, 0],
  ]);
});

void test('folds: 10 or more siblings added or removed together, by folder, deterministic', () => {
  const removed = Array.from({ length: FOLD_MIN }, (_, i) => node(`old/f${String(i).padStart(2, '0')}.ts`, 'removed'));
  const added = Array.from({ length: FOLD_MIN - 1 }, (_, i) => node(`new/g${i}.ts`, 'added'));
  const data: DependencyDiagramData = {
    view: 'modules',
    nodes: [node('main.ts', 'changed'), ...removed.reverse(), ...added],
    edges: [...removed.map((item) => edge('main.ts', item.id, 'removed')), ...added.map((item) => edge('main.ts', item.id, 'added'))],
  };
  const folds = foldGroups(data);
  assert.deepEqual(folds.map((fold) => [fold.id, fold.members.length, fold.noun]), [['fold:removed:old', FOLD_MIN, 'files']]);
  assert.deepEqual(folds[0].members, [...folds[0].members].sort(), 'members in order whatever the input order');
  assert.deepEqual(foldGroups({ ...data, nodes: [...data.nodes].reverse() }), folds);
  // Closed: one node, one joined edge; open: every member, every edge.
  const closed = displayGraph(data);
  assert.equal(closed.nodes.filter((item) => item.fold).length, 1);
  assert.equal(closed.nodes.length, 1 + 1 + added.length);
  assert.equal(closed.edges.filter((item) => item.to === 'fold:removed:old').length, 1);
  const open = displayGraph(data, new Set(['fold:removed:old']));
  assert.equal(open.nodes.length, data.nodes.length);
  assert.equal(open.edges.length, data.edges.length);
  // Files and packages in one folder fold on their own, each with its own kind.
  const packages = Array.from({ length: FOLD_MIN }, (_, i) => node(`old/p${i}/`, 'removed'));
  const both = foldGroups({ ...data, nodes: [...data.nodes, ...packages] });
  assert.deepEqual(both.map((fold) => [fold.id, fold.noun, fold.members.length]), [
    ['fold:removed:old', 'files', FOLD_MIN],
    ['fold:removed:packages:old', 'packages', FOLD_MIN],
  ]);
  // Mixed statuses or a moved node's old place never fold together.
  assert.deepEqual(foldGroups({ ...data, nodes: data.nodes.map((item, i) => (i === 3 ? { ...item, status: 'context' } : item)) }), []);
});

void test('the fixture folds deps/legacy/ into "12 files removed", and opens it in place', () => {
  const data = modulesOf();
  const { source, folds } = dependencyMermaid(data);
  assert.equal(folds.length, 1);
  assert.match(source, /f0[0-9a-z]+\["12 files removed<br\/>deps\/legacy\/"\]:::removed/);
  assert.equal(outlineFlowchart(source).nodes.length, 6);
  const opened = dependencyMermaid(data, new Set([folds[0].fold.id]));
  // Every node keeps its Mermaid id whichever folds are open.
  const closedIds = mermaidIds(displayGraph(data).nodes);
  const openIds = mermaidIds(displayGraph(data, new Set([folds[0].fold.id])).nodes);
  for (const [id, mermaid] of closedIds) if (openIds.has(id)) assert.equal(openIds.get(id), mermaid, id);
  assert.equal(opened.folds.length, 0);
  assert.equal(outlineFlowchart(opened.source).nodes.length, 5 + LEGACY_FILES.length);
  // In place: the list shows the members where the fold was.
  const titles = changeList(data, new Set([folds[0].fold.id])).map((group) => group.title);
  assert.deepEqual(titles.slice(0, 4), ['batch.ts', 'dispatch.ts', 'step-01.ts', 'step-02.ts']);
  assert.equal(changeList(data).map((group) => group.title)[2], '12 files removed');
});

void test('the list agrees with the picture: every node and edge once, with the same change', () => {
  for (const data of [modulesOf(), callsOf()]) {
    for (const open of [new Set<string>(), new Set(foldGroups(data).map((fold) => fold.id))]) {
      const picture = pictureShape(data, open);
      const list = listShape(data, changeList(data, open));
      assert.deepEqual(list.nodes, picture.nodes, `${data.view}: nodes`);
      assert.deepEqual(list.edges, picture.edges, `${data.view}: edges`);
    }
  }
});

void test('the list as text: glyphs for added, removed, changed and moved, grouped by module', () => {
  assert.equal(
    listText(changeList(callsOf())),
    [
      'batch.ts (deps/)',
      '  + drain()',
      '    + calls sizeBatch()',
      '    + calls dispatch()',
      '  → sizeBatch() (moved from worker.ts)',
      'worker.ts (deps/)',
      '  → sizeBatch() (old place)',
      '    work()',
      '    → calls sizeBatch() (after the move)',
      '    → calls sizeBatch() (before the move)',
      'dispatch.ts (deps/)',
      '    dispatch()',
      '    + calls drain()',
      '    − calls work()',
    ].join('\n')
  );
  const modules = listText(changeList(modulesOf()));
  assert.match(modules, /^\+ batch\.ts \(deps\/\)$/m);
  assert.match(modules, /^~ queue\.ts \(deps\/\)\n {2}− imports 12 files in deps\/legacy\/$/m);
  assert.match(modules, /^− 12 files removed \(deps\/legacy\/\)$/m);
});

void test('the legend names the marks drawn, in a fixed order, and the card folds it past the limit', () => {
  assert.deepEqual(legendMarks(displayGraph(modulesOf())), ['edge-added', 'edge-removed', 'edge-unchanged', 'node-added', 'node-changed', 'fold', 'cycle']);
  assert.deepEqual(legendMarks(displayGraph(callsOf())), ['edge-added', 'edge-removed', 'edge-moved', 'node-added', 'node-moved']);
  assert.ok(legendMarks(displayGraph(modulesOf())).length > LEGEND_LIMIT, 'the fixture has more marks than the legend shows at first');
});

void test('the picture names each change in words and reserves the row on unchanged nodes', () => {
  const { source } = dependencyMermaid(callsOf());
  const prepared = prepareMermaid(source, 'architecture', DIAGRAM_TOKENS.light, false);
  assert.match(prepared, /n0[0-9a-z]+\[".*<span class='dg-status dg-status-added'>Added<\/span>"\]:::added/);
  assert.match(prepared, /m0[0-9a-z]+\[".*<span class='dg-status dg-status-changed'>Moved<\/span>"\]:::changed/);
  assert.match(prepared, /g0[0-9a-z]+\[".*<span class='dg-status dg-status-old'>Old place<\/span>"\]:::old/);
  // Unchanged nodes carry the same row, hidden: every node is as tall.
  assert.match(prepared, /n0[0-9a-z]+\[".*<span class='dg-status dg-status-none'>[^<]+<\/span>"\]:::context/);
  const removed = prepareMermaid(dependencyMermaid(modulesOf()).source, 'architecture', DIAGRAM_TOKENS.dark, true);
  assert.match(removed, /f0[0-9a-z]+\[".*<span class='dg-status dg-status-removed'>Removed<\/span>"\]:::removed/);
  // A fold's label is a count, not a name: it sits in an inline block, so the removed strike-through skips it.
  assert.match(removed, /f0[0-9a-z]+\["<span class='dg-fold-label'>12 files removed<\/span><br\/><span class='dg-fold-label'>/);
  // Other diagrams keep their own marks.
  assert.match(prepareMermaid('flowchart LR\n  A["Cache"]:::added', 'architecture', DIAGRAM_TOKENS.light, false), /dg-new/);
  // A removed node in any flowchart says so in words too, not only struck and dashed.
  assert.match(prepareMermaid('flowchart LR\n  A["Old cache"]:::removed', 'architecture', DIAGRAM_TOKENS.light, false), /A\["Old cache<br\/><span class='dg-removed'>removed<\/span>"\]:::removed/);
});

void test('the picture styles its change by role: the graph classes, a link style per added and removed edge, none for a move', () => {
  const tokens = DIAGRAM_TOKENS.light;
  for (const data of [modulesOf(), callsOf()]) {
    const source = dependencyMermaid(data).source;
    const prepared = prepareMermaid(source, 'architecture', tokens, false).split('\n');
    // The dependency graph's own classes (green added, red removed, a muted old place), not the model diagrams' roles.
    assert.deepEqual(prepared.filter((line) => line.startsWith('classDef ')), dependencyGraphClassDefs(tokens).split('\n'));
    // Each added edge (==>) and removed one (-.->) gets a link style by its index; unchanged edges and a move's edges
    // (after MOVE_EDGE_MARK) get none.
    const lines = source.split('\n');
    const edges = lines.flatMap((line, at) => (/\s(?:==>|-\.->|-->)/.test(line) ? [{ line, moved: lines[at - 1].trim() === MOVE_EDGE_MARK }] : []));
    const indexes = (pattern: RegExp) => edges.flatMap((edge, index) => (!edge.moved && pattern.test(edge.line) ? [index] : [])).join(',');
    const styled = prepared.filter((line) => line.startsWith('linkStyle ')).map((line) => line.split(' ')[1]);
    assert.deepEqual(styled, [indexes(/==>/), indexes(/-\.->/)].filter(Boolean), `${data.view}: a link style for the added, then the removed edges`);
    const movedIndexes = edges.flatMap((edge, index) => (edge.moved ? [String(index)] : []));
    assert.ok(!styled.join(',').split(',').some((index) => movedIndexes.includes(index)), `${data.view}: no link style on a move's edge`);
  }
  // A moved node's old place is a move, not a removal: its own class, dashed.
  const moved = prepareMermaid(dependencyMermaid(callsOf()).source, 'architecture', tokens, false);
  assert.match(moved, /^\s*g0[0-9a-z]+\[.*\]:::old$/m);
  assert.doesNotMatch(moved, /^\s*g0[0-9a-z]+\[.*\]:::removed$/m);
  assert.match(moved, /^classDef old .*stroke-dasharray/m);
  // A source saved before the move mark: its move edges, by their words, get no link style either.
  const older = 'flowchart LR\n  %% dependency-graph\n  a["A"]:::context\n  b["B"]:::changed\n  a -.->|before the move| b\n  a ==>|after the move| b';
  assert.doesNotMatch(prepareMermaid(older, 'architecture', tokens, false), /linkStyle/);
  // The model's diagrams keep their accent roles: their own classes, no link style.
  const model = prepareMermaid('flowchart LR\n  A["Cache"]:::added ==> B["Old"]:::removed', 'architecture', tokens, false);
  assert.ok(model.endsWith(roleClassDefs(tokens)));
  assert.doesNotMatch(model, /linkStyle/);
});

void test('an export carries each view with its folds drawn open, and reads it back', async () => {
  const diagrams = fixture();
  const sources: string[] = [];
  const renderers: SnapshotRenderers = {
    mermaid: (source, dark) => {
      sources.push(source);
      return Promise.resolve(`<svg viewBox="0 0 10 10" data-theme="${dark ? 'dark' : 'light'}"><g class="node"></g></svg>`);
    },
    theme: () => 'gnosis-github-dark',
    diff: (file) => Promise.resolve(file.hunks.map(() => '<pre data-diff=""><code></code></pre>')),
    dependencies: () => Promise.resolve(diagrams),
  };
  for (const code of ['diffs', 'none'] as const) {
    const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code, gnosisVersion: 'test', now: new Date('2026-12-09T00:00:00Z') }, renderers);
    const read = validateExplanationSnapshot(JSON.parse(JSON.stringify(snapshot)));
    assert.ok(read.ok, read.ok ? '' : read.error);
    const modules = read.snapshot.overview?.diagrams.find((d) => d.id === 'dependencies-modules');
    assert.ok(modules?.dependency, 'the module view');
    assert.equal(modules.dependency.nodes.length, modulesOf().nodes.length);
    assert.deepEqual(modules.dependency.variants?.map((variant) => variant.open), [['fold:removed:deps/legacy']]);
    assert.deepEqual(parts(modules.dependency), parts(modulesOf()));
    assert.ok(sources.includes(dependencyMermaid(modulesOf(), new Set(['fold:removed:deps/legacy'])).source), 'the open fold is drawn');
    // Without code, nodes name no file or line.
    if (code === 'none') assert.ok(modules.dependency.nodes.every((item) => item.path === undefined && item.line === undefined));
    else assert.ok(modules.dependency.nodes.some((item) => item.path));
  }
  // Malformed views are rejected, not dropped silently.
  const snapshot = await buildExplanationSnapshot(exportFixtureReview(), { code: 'diffs', gnosisVersion: 'test', now: new Date('2026-12-09T00:00:00Z') }, renderers);
  const raw = JSON.parse(JSON.stringify(snapshot)) as { overview: { diagrams: { dependency?: { nodes: { status: string }[] } }[] } };
  const dependency = raw.overview.diagrams.find((d) => d.dependency)?.dependency;
  assert.ok(dependency);
  dependency.nodes[0].status = 'exploded';
  assert.equal(validateExplanationSnapshot(raw).ok, false);
});

void test('an exported view opens its folds only with a drawing for every combination, and caps how many it checks', () => {
  const folder = (name: string) => Array.from({ length: FOLD_MIN }, (_, i) => node(`${name}/f${i}.ts`, 'removed'));
  const view = (count: number): DependencyDiagramData => ({ view: 'modules', nodes: Array.from({ length: count }, (_, i) => folder(`d${String(i).padStart(2, '0')}`)).flat(), edges: [] });
  const two = view(2);
  const [a, b] = foldGroups(two).map((fold) => fold.id);
  assert.equal(exportFoldable(two, [{ open: [a] }, { open: [b] }, { open: [b, a] }]), true, 'every combination, in any order');
  assert.equal(exportFoldable(two, [{ open: [a] }, { open: [a, b] }]), false, 'one missing');
  assert.equal(exportFoldable(view(0)), true, 'nothing to fold');
  // A crafted file with many folds is refused at once, never walked combination by combination.
  assert.equal(foldGroups(view(40)).length, 40);
  assert.equal(exportFoldable(view(EXPORT_FOLDS + 1), []), false);
  assert.equal(exportFoldable(view(40), []), false);
});
