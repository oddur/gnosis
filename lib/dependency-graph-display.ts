import type { GraphEdge, GraphNode, GraphNodeStatus } from './dependency-graph';
import type { DiagramLink } from './explanation-diagrams';
import { escapeLabelEntities } from './mermaid-diagram';

/**
 * How the dependency graph (lib/dependency-graph.ts) shows its change, from one view's nodes and edges. Pure and
 * deterministic: the picture (`dependencyMermaid`), the list (`changeList`), the summary line (`changeSummary`) and the
 * legend (`legendMarks`) are all read from the same display graph (`displayGraph`), so they always agree.
 *
 * - A moved node keeps its "moved from" note, and its old place is drawn too: the edges it had there as removed, the
 *   edges it has now as added.
 * - 10 or more nodes in the same folder (or the same file, for definitions) that were all added, or all removed, fold
 *   into one node, "12 files removed", until the reader opens it.
 */

/** One view of the graph, as a computed diagram carries it: the app and an export draw it from this. */
export interface DependencyDiagramData {
  view: 'modules' | 'calls';
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** New import cycles (the module view). */
  cycles?: number;
  /** An export without a drawing for every fold opened: its folds stay closed. */
  foldable?: false;
  /** The summary line, when it counts more than is drawn (the overview: the edges noted at hubs). */
  summary?: SummaryPart[];
  /** Quiet lines under the summary (the overview: test files left out, edges noted at hubs, the grouping). */
  notes?: string[];
  /** Too large to draw: shown as the list only (the overview, lib/dependency-graph.ts `overviewView`). */
  listOnly?: true;
}

/** A node as drawn: a graph node, the old place of a moved one, or a fold. */
export interface DisplayNode extends GraphNode {
  /** The old place of the moved node with this id. */
  ghostOf?: string;
  /** The fold this node stands for. */
  fold?: FoldGroup;
}
/** An edge as drawn. `moved`: it changed only because one of its ends moved. */
export interface DisplayEdge extends GraphEdge {
  moved?: true;
}
export interface FoldGroup {
  /** `fold:removed:deps/legacy`. */
  id: string;
  status: 'added' | 'removed';
  /** The folder (modules) or file (definitions) the members share. */
  parent: string;
  /** Member node ids, in order. */
  members: string[];
  /** "files", "packages" or "definitions". */
  noun: string;
}
export interface DisplayGraph {
  nodes: DisplayNode[];
  edges: DisplayEdge[];
  /** Every fold of the view, open or not. */
  folds: FoldGroup[];
}

/** At least this many sibling nodes added or removed together fold into one. */
export const FOLD_MIN = 10;
/** Folds an export draws every combination of: past it, the export's folds stay closed. */
export const EXPORT_FOLDS = 3;

/**
 * Whether an exported view's folds can open: at most `EXPORT_FOLDS` of them, and a drawing for every combination of
 * open folds. A file is untrusted, so the check stops at the cap and at the first combination missing.
 */
export function exportFoldable(view: DependencyDiagramData, variants: readonly { open: readonly string[] }[] = []): boolean {
  const folds = foldGroups(view);
  if (folds.length > EXPORT_FOLDS) return false;
  const drawn = new Set(variants.map((variant) => [...variant.open].sort().join('\u0000')));
  for (let mask = 1; mask < 1 << folds.length; mask++)
    if (!drawn.has(folds.filter((_, i) => mask & (1 << i)).map((fold) => fold.id).sort().join('\u0000'))) return false;
  return true;
}

const GHOST = '\u0000was';
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const dirname = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** The folder or file a node sits in: what its siblings share. */
function parentOf(node: GraphNode, view: DependencyDiagramData['view']): string {
  if (view === 'calls') return node.id.slice(0, node.id.indexOf('#'));
  return node.id.endsWith('/') ? dirname(node.id.slice(0, -1)) : dirname(node.id);
}

/**
 * The view with each moved node's old place drawn: a node that is gone (`ghostOf`), with the edges the moved node had
 * there as removed, and the edges it has now as added. An edge that changed for another reason keeps its status: a
 * removed one starts or ends at the old place.
 */
export function withMoves(data: DependencyDiagramData): { nodes: DisplayNode[]; edges: DisplayEdge[] } {
  const moved = new Map(data.nodes.filter((node) => node.status === 'moved' && node.movedFrom).map((node) => [node.id, node]));
  const nodes: DisplayNode[] = [...data.nodes];
  for (const node of moved.values()) {
    const from = node.movedFrom as string;
    const ghost: DisplayNode = node.renamed
      ? { id: node.id + GHOST, label: from.endsWith(')') ? from : `${from}()`, ...(node.detail ? { detail: node.detail } : {}), status: 'removed', ghostOf: node.id }
      : data.view === 'modules'
        ? { id: node.id + GHOST, label: basename(from), ...(dirname(from) ? { detail: `${dirname(from)}/` } : {}), status: 'removed', ghostOf: node.id }
        : { id: node.id + GHOST, label: node.label, detail: from, status: 'removed', ghostOf: node.id };
    nodes.push(ghost);
  }
  const old = (id: string) => (moved.has(id) ? id + GHOST : id);
  const edges: DisplayEdge[] = [];
  for (const edge of data.edges) {
    const touches = moved.has(edge.from) || moved.has(edge.to);
    if (!touches || edge.status === 'added') edges.push(edge);
    else if (edge.status === 'removed') edges.push({ ...edge, from: old(edge.from), to: old(edge.to) });
    else {
      edges.push({ from: old(edge.from), to: old(edge.to), status: 'removed', moved: true });
      edges.push({ ...edge, status: 'added', moved: true });
    }
  }
  return { nodes, edges };
}

/** The view's folds: 10 or more siblings, in one folder or file, all added or all removed. Old places never fold. */
export function foldGroups(data: DependencyDiagramData): FoldGroup[] {
  const groups = new Map<string, FoldGroup>();
  for (const node of [...data.nodes].sort((a, b) => a.id.localeCompare(b.id))) {
    if (node.status !== 'added' && node.status !== 'removed') continue;
    const parent = parentOf(node, data.view);
    // Files and packages in one folder fold apart: a fold names one kind.
    const noun = data.view === 'calls' ? 'definitions' : node.id.endsWith('/') ? 'packages' : 'files';
    const id = noun === 'packages' ? `fold:${node.status}:packages:${parent}` : `fold:${node.status}:${parent}`;
    const group = groups.get(id) ?? { id, status: node.status, parent, members: [], noun };
    group.members.push(node.id);
    groups.set(id, group);
  }
  return [...groups.values()].filter((group) => group.members.length >= FOLD_MIN).sort((a, b) => a.id.localeCompare(b.id));
}

/** A fold's name: "12 files removed". */
export const foldLabel = (fold: FoldGroup) => `${fold.members.length} ${fold.noun} ${fold.status}`;
/** Where a fold is: "deps/legacy/", or a file's name. */
export const foldDetail = (fold: FoldGroup, view: DependencyDiagramData['view']) =>
  view === 'calls' ? basename(fold.parent) : fold.parent ? `${fold.parent}/` : '(root)';

/**
 * What the picture and the list show, with the folds in `open` opened: moves drawn (`withMoves`), each closed fold one
 * node in place of its members, and their edges joined (one per end, status and move). Nodes in reading order: by id,
 * a fold where its first member was, an old place just after the node that moved.
 */
export function displayGraph(data: DependencyDiagramData, open: ReadonlySet<string> = new Set()): DisplayGraph {
  const folds = foldGroups(data);
  const { nodes, edges } = withMoves(data);
  const foldOf = new Map<string, FoldGroup>();
  for (const fold of folds) if (!open.has(fold.id)) for (const member of fold.members) foldOf.set(member, fold);
  const shown: { node: DisplayNode; key: string }[] = [];
  const placed = new Set<string>();
  for (const node of nodes) {
    const fold = foldOf.get(node.id);
    if (!fold) {
      shown.push({ node, key: node.ghostOf ? node.ghostOf + GHOST : node.id });
      continue;
    }
    if (placed.has(fold.id)) continue;
    placed.add(fold.id);
    shown.push({
      node: { id: fold.id, label: foldLabel(fold), detail: foldDetail(fold, data.view), status: fold.status, fold },
      key: fold.members[0],
    });
  }
  shown.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const at = (id: string) => foldOf.get(id)?.id ?? id;
  const joined = new Map<string, DisplayEdge>();
  for (const edge of edges) {
    const from = at(edge.from),
      to = at(edge.to);
    if (from === to && from !== edge.from) continue;
    const key = [from, to, edge.status, edge.moved ? 'moved' : ''].join('\u0000');
    const seen = joined.get(key);
    if (seen) {
      if (edge.cycle) seen.cycle = true;
      continue;
    }
    joined.set(key, { ...edge, from, to });
  }
  const rank = { added: 0, removed: 1, unchanged: 2 } as const;
  const order = new Map(shown.map(({ node }, index) => [node.id, index]));
  const shownEdges = [...joined.values()].sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      (order.get(a.from) ?? 0) - (order.get(b.from) ?? 0) ||
      (order.get(a.to) ?? 0) - (order.get(b.to) ?? 0) ||
      Number(!!a.moved) - Number(!!b.moved)
  );
  return { nodes: shown.map(({ node }) => node), edges: shownEdges, folds };
}

// ── The picture ─────────────────────────────────────────────────────────────

/**
 * The line after a dependency graph's header: lib/diagram-theme.ts then names every node's change in words ("Added",
 * "Removed", "Changed", "Moved") and reserves that row on unchanged nodes too, so the marks never move the layout.
 */
export const DEPENDENCY_GRAPH_MARK = '%% dependency-graph';
/**
 * The line before an edge that changed only because one of its ends moved (`DisplayEdge.moved`): lib/diagram-theme.ts
 * draws it in neutral ink, never as an added or removed import.
 */
export const MOVE_EDGE_MARK = '%% move';

/** A label Mermaid reads as written: its specials as entity codes. */
const labelPart = (text: string) =>
  escapeLabelEntities(text.replace(/[\r\n]+/g, ' ').slice(0, 80))
    .replace(/"/g, '#quot;')
    .replace(/</g, '#60;')
    .replace(/>/g, '#62;')
    .replace(/[|`]/g, ' ');

const ROLE: Record<GraphNodeStatus, string> = { added: 'added', removed: 'removed', moved: 'changed', changed: 'changed', context: 'context' };

/** A node's second line: where it moved from, else its folder or file. */
export const nodeNote = (node: GraphNode) => (node.movedFrom ? `${node.renamed ? 'renamed from' : 'moved from'} ${node.movedFrom}` : node.detail);

/** An edge's words: "added", "removed", "before the move", "after the move", with "cycle" on a new cycle. */
export function edgeWords(edge: DisplayEdge): string {
  if (edge.moved) return edge.status === 'removed' ? 'before the move' : 'after the move';
  // An edge between two folders stands for each import it joins: "3 added".
  const word = [edge.count && edge.count > 1 ? String(edge.count) : '', edge.status === 'unchanged' ? '' : edge.status].filter(Boolean).join(' ');
  return edge.cycle ? (word ? `${word}, cycle` : 'cycle') : word;
}

/** FNV-1a, base 36: a short, stable token for an id. */
function hashId(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(36);
}

/**
 * Each node's Mermaid id, from its own id, so it stays the same whichever folds are open: `n` a node, `m` a moved
 * node, `g` its old place, `f` a fold, then a hash of the id (lib/diagram-theme.ts reads the letter). Two ids with the
 * same hash take a suffix, in id order.
 */
export function mermaidIds(nodes: readonly DisplayNode[]): Map<string, string> {
  const ids = new Map<string, string>();
  const taken = new Set<string>();
  for (const node of [...nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    // The digit after the letter keeps an id clear of Mermaid's keywords (`graph`, `flowchart`).
    const base = `${node.fold ? 'f' : node.ghostOf ? 'g' : node.status === 'moved' ? 'm' : 'n'}0${hashId(node.id)}`;
    let id = base;
    for (let i = 1; taken.has(id); i++) id = `${base}x${i}`;
    taken.add(id);
    ids.set(node.id, id);
  }
  return ids;
}

/**
 * The display graph as a Mermaid flowchart (lib/diagram-theme.ts styles the roles), with ids from `mermaidIds`; added edges thick, removed ones dotted, each labelled in words. Each node that still exists
 * links to its file and line; each closed fold is in `folds`, by its Mermaid id.
 */
export function dependencyMermaid(
  data: DependencyDiagramData,
  open: ReadonlySet<string> = new Set()
): { source: string; links: DiagramLink[]; folds: { node: string; fold: FoldGroup }[] } {
  const display = displayGraph(data, open);
  const ids = mermaidIds(display.nodes);
  const lines = ['flowchart LR', `  ${DEPENDENCY_GRAPH_MARK}`];
  const links: DiagramLink[] = [];
  const folds: { node: string; fold: FoldGroup }[] = [];
  // Changed nodes link first: an export keeps the first 24 links.
  const ordered = [...display.nodes].sort((a, b) => Number(a.status === 'context') - Number(b.status === 'context'));
  for (const node of ordered) {
    const id = ids.get(node.id) as string;
    const second = node.ghostOf ? node.detail : nodeNote(node);
    const label = second ? `${labelPart(node.label)}<br/>${labelPart(second)}` : labelPart(node.label);
    lines.push(`  ${id}["${label}"]:::${ROLE[node.status]}`);
    if (node.path && node.line) links.push({ node: id, filePath: node.path, startLine: node.line });
    if (node.fold) folds.push({ node: id, fold: node.fold });
  }
  for (const edge of display.edges) {
    const from = ids.get(edge.from),
      to = ids.get(edge.to);
    if (!from || !to) continue;
    const words = edgeWords(edge);
    // A move's edges: dashed at the old place, solid at the new one, neither thick.
    if (edge.moved) lines.push(`  ${MOVE_EDGE_MARK}`, edge.status === 'removed' ? `  ${from} -.->|${words}| ${to}` : `  ${from} -->|${words}| ${to}`);
    else if (edge.status === 'added') lines.push(`  ${from} ==>|${words}| ${to}`);
    else if (edge.status === 'removed') lines.push(`  ${from} -.->|${words}| ${to}`);
    else lines.push(`  ${from} -->${words ? `|${words}|` : ''} ${to}`);
  }
  return { source: lines.join('\n'), links, folds };
}

// ── The summary line ────────────────────────────────────────────────────────

/** One kind in the summary line: "14 imports +3 −2", or a count alone: "1 moved". */
export interface SummaryPart {
  kind: 'modules' | 'definitions' | 'imports' | 'calls' | 'moved' | 'cycles';
  /** What there is after the PR (gone ones are not counted), or how many moved or new cycles. */
  count: number;
  noun: string;
  added: number;
  removed: number;
}

/**
 * The view's change, one part per kind present: its nodes and edges after the PR, with how many were added and
 * removed, then what moved and the new cycles. "6 modules +1 · 14 imports +3 −2 · 1 moved". An old place drawn for a
 * moved node, and the edges that changed only because a node moved, are counted as the move.
 */
export function changeSummary(data: DependencyDiagramData): SummaryPart[] {
  if (data.summary) return data.summary;
  const parts: SummaryPart[] = [];
  const nodes = data.nodes;
  const nodeKind = data.view === 'modules' ? 'modules' : 'definitions';
  const edgeKind = data.view === 'modules' ? 'imports' : 'calls';
  const nodeCount = nodes.filter((node) => node.status !== 'removed').length;
  const nodePart: SummaryPart = {
    kind: nodeKind,
    count: nodeCount,
    noun: nodeKind === 'modules' ? (nodeCount === 1 ? 'module' : 'modules') : nodeCount === 1 ? 'definition' : 'definitions',
    added: nodes.filter((node) => node.status === 'added').length,
    removed: nodes.filter((node) => node.status === 'removed').length,
  };
  const edgeCount = data.edges.filter((edge) => edge.status !== 'removed').length;
  const edgePart: SummaryPart = {
    kind: edgeKind,
    count: edgeCount,
    noun: edgeKind === 'imports' ? (edgeCount === 1 ? 'import' : 'imports') : edgeCount === 1 ? 'call' : 'calls',
    added: data.edges.filter((edge) => edge.status === 'added').length,
    removed: data.edges.filter((edge) => edge.status === 'removed').length,
  };
  for (const part of [nodePart, edgePart]) if (part.count || part.added || part.removed) parts.push(part);
  const moved = nodes.filter((node) => node.status === 'moved').length;
  if (moved) parts.push({ kind: 'moved', count: moved, noun: 'moved', added: 0, removed: 0 });
  if (data.cycles) parts.push({ kind: 'cycles', count: data.cycles, noun: data.cycles === 1 ? 'new cycle' : 'new cycles', added: 0, removed: 0 });
  return parts;
}

/** The summary as one line of text: "6 modules +1 · 14 imports +3 −2 · 1 moved". */
export const summaryText = (parts: readonly SummaryPart[]) =>
  parts.map((part) => [`${part.count} ${part.noun}`, part.added ? `+${part.added}` : '', part.removed ? `−${part.removed}` : ''].filter(Boolean).join(' ')).join(' · ');

/** One part as a screen reader says it: "14 imports, 3 added, 2 removed". */
export const summaryPartWords = (part: SummaryPart) =>
  [`${part.count} ${part.noun}`, part.added ? `${part.added} added` : '', part.removed ? `${part.removed} removed` : ''].filter(Boolean).join(', ');

// ── The list ────────────────────────────────────────────────────────────────

export type ChangeMark = 'added' | 'removed' | 'changed' | 'moved' | 'unchanged';
/** The glyph each mark shows, and the word a screen reader says for it. */
export const MARK_GLYPH: Record<ChangeMark, string> = { added: '+', removed: '−', changed: '~', moved: '→', unchanged: ' ' };
export const MARK_WORD: Record<ChangeMark, string> = { added: 'Added', removed: 'Removed', changed: 'Changed', moved: 'Moved', unchanged: 'Unchanged' };

export interface ListRow {
  mark: ChangeMark;
  /** "batch.ts", "imports queue.ts", "calls drain()". */
  text: string;
  /** A second note: a folder, "moved from worker.ts", "before the move". */
  note?: string;
  /** A definition's call, under it. */
  nested?: boolean;
  /** The node or edge it shows: a node id, or `from→to:status` for an edge. */
  ref: string;
  /** A closed fold's row (the call view). */
  fold?: FoldGroup;
}
export interface ListGroup {
  /** The module: a file, a package, a fold. */
  id: string;
  title: string;
  detail?: string;
  mark: ChangeMark;
  /** A closed fold: the group stands for its members. */
  fold?: FoldGroup;
  rows: ListRow[];
}

const nodeMark = (node: DisplayNode): ChangeMark => (node.ghostOf ? 'moved' : node.status === 'moved' ? 'moved' : node.status === 'context' ? 'unchanged' : node.status);
// A move's edge is a move, as the picture draws it: never an added or removed import.
const edgeMark = (edge: DisplayEdge): ChangeMark => (edge.moved ? 'moved' : edge.status === 'unchanged' ? 'unchanged' : edge.status);
const noteOf = (node: DisplayNode) => (node.ghostOf ? `${node.detail ? `${node.detail}, ` : ''}old place` : nodeNote(node));

/**
 * The same display graph as a list, grouped by module: in the module view a group per module with the imports it
 * makes; in the call view a group per file with each definition and the calls it makes. Every node and edge of the
 * picture is in it once, with the same change.
 */
export function changeList(data: DependencyDiagramData, open: ReadonlySet<string> = new Set()): ListGroup[] {
  const display = displayGraph(data, open);
  const byId = new Map(display.nodes.map((node) => [node.id, node]));
  const name = (id: string, moved?: boolean) => {
    const node = byId.get(id);
    if (!node) return id;
    if (node.fold) return `${node.fold.members.length} ${node.fold.noun} in ${node.detail ?? ''}`;
    return node.ghostOf && !moved ? `${node.label} at its old place` : node.label;
  };
  const outgoing = (id: string) =>
    display.edges
      .filter((edge) => edge.from === id)
      .map((edge): ListRow => {
        const many = edge.count && edge.count > 1 ? `${edge.count} ${data.view === 'modules' ? 'imports' : 'calls'}` : '';
        const words = [many, edge.moved ? edgeWords(edge) : edge.cycle ? 'cycle' : ''].filter(Boolean).join(', ') || undefined;
        return { mark: edgeMark(edge), text: `${data.view === 'modules' ? 'imports' : 'calls'} ${name(edge.to, edge.moved)}`, ...(words ? { note: words } : {}), nested: data.view === 'calls', ref: `${edge.from}→${edge.to}:${edge.status}${edge.moved ? ':moved' : ''}` };
      });
  if (data.view === 'modules')
    return display.nodes.map((node) => {
      const note = noteOf(node);
      return { id: node.id, title: node.label, ...(note ? { detail: note } : {}), mark: nodeMark(node), ...(node.fold ? { fold: node.fold } : {}), rows: outgoing(node.id) };
    });
  // Calls: a group per file, in the order its first definition is drawn. An old place is in its old file.
  const groups = new Map<string, ListGroup>();
  const fileOf = (id: string) => id.slice(0, id.indexOf('#'));
  // An old place names its file by name only: the one file of that name the view has, else a group of its own.
  const byName = new Map<string, string[]>();
  for (const node of display.nodes)
    if (!node.ghostOf && !node.fold) {
      const file = fileOf(node.id);
      const same = byName.get(basename(file)) ?? [];
      if (!same.includes(file)) byName.set(basename(file), [...same, file]);
    }
  for (const node of display.nodes) {
    const moved = node.ghostOf ? byId.get(node.ghostOf) : undefined;
    const id = node.ghostOf ?? node.id;
    const file = node.fold ? node.fold.parent : fileOf(id);
    const named = node.ghostOf && !moved?.renamed ? byName.get(node.detail ?? '') : undefined;
    const key = node.ghostOf && !moved?.renamed ? (named?.length === 1 ? named[0] : `was:${node.detail ?? ''}`) : file;
    const fresh: ListGroup = {
      id: key,
      title: key.startsWith('was:') ? key.slice(4) : basename(key),
      ...(!key.startsWith('was:') && dirname(key) ? { detail: `${dirname(key)}/` } : {}),
      mark: 'unchanged',
      rows: [],
    };
    const group = groups.get(key) ?? fresh;
    // The group names the file: a definition notes only where it moved from, or that it is the old place.
    const note = node.fold ? 'folded' : node.ghostOf ? 'old place' : node.movedFrom ? nodeNote(node) : undefined;
    group.rows.push({ mark: nodeMark(node), text: node.label, ...(note ? { note } : {}), ref: node.id, ...(node.fold ? { fold: node.fold } : {}) });
    group.rows.push(...outgoing(node.id));
    if (node.fold) group.fold = node.fold;
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The list as plain text, one row a line with its glyph: what the diagram card's Text version reads. */
export function listText(groups: readonly ListGroup[]): string {
  const lines: string[] = [];
  for (const group of groups) {
    lines.push(`${group.mark === 'unchanged' ? '' : `${MARK_GLYPH[group.mark]} `}${group.title}${group.detail ? ` (${group.detail})` : ''}`);
    for (const row of group.rows) lines.push(`${row.nested ? '    ' : '  '}${MARK_GLYPH[row.mark]} ${row.text}${row.note ? ` (${row.note})` : ''}`);
  }
  return lines.join('\n');
}

// ── The legend ──────────────────────────────────────────────────────────────

export type LegendMark = 'edge-added' | 'edge-removed' | 'edge-unchanged' | 'edge-moved' | 'node-added' | 'node-removed' | 'node-changed' | 'node-moved' | 'fold' | 'cycle';
/** The legend's marks in a fixed order. */
export const LEGEND_ORDER: readonly LegendMark[] = ['edge-added', 'edge-removed', 'edge-unchanged', 'edge-moved', 'node-added', 'node-removed', 'node-changed', 'node-moved', 'fold', 'cycle'];
/** The legend shows this many marks, and folds the rest into "N more". */
export const LEGEND_LIMIT = 5;

/** The marks the picture draws, in the legend's order. */
export function legendMarks(display: DisplayGraph): LegendMark[] {
  const present = new Set<LegendMark>();
  for (const edge of display.edges) {
    present.add(edge.moved ? 'edge-moved' : edge.status === 'added' ? 'edge-added' : edge.status === 'removed' ? 'edge-removed' : 'edge-unchanged');
    if (edge.cycle) present.add('cycle');
  }
  for (const node of display.nodes) {
    if (node.fold) present.add('fold');
    else if (node.ghostOf || node.status === 'moved') present.add('node-moved');
    else if (node.status === 'added') present.add('node-added');
    else if (node.status === 'removed') present.add('node-removed');
    else if (node.status === 'changed') present.add('node-changed');
  }
  // A fold stays in the legend while it is open: closing it again draws the fold.
  if (display.folds.length) present.add('fold');
  return LEGEND_ORDER.filter((mark) => present.has(mark));
}
