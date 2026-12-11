import type { CallFact, DefinitionFact, FileFacts, GraphLanguage, ImportFact } from './dependency-graph-facts';
import { TS_EXTENSIONS } from './import-paths';
import type { ExplanationDiagram } from './explanation-diagrams';
import { changeSummary, dependencyMermaid, displayGraph, type DependencyDiagramData } from './dependency-graph-display';
import { pathFileKinds } from './file-kinds';

/**
 * The dependency and call-graph diff of a PR (docs: Dependencies), built only from the code: no model call.
 *
 * - Module graph: each changed file, and its direct import neighbours, to the files it imports, resolved per language
 *   (relative script imports, Python packages, Go packages by go.mod, Rust `crate::`/`self::`/`super::` paths and
 *   `mod x;`). Imports from outside the repository are left out.
 * - Call graph: each definition in a changed file to the definitions it calls, matched by name in its own file (Go:
 *   package) or in a module it imports. Fail closed: a name that resolves to nothing, or to more than one definition,
 *   or that an outside import could bind, is left out. Calls on an instance (`obj.save()`) are left out too: their
 *   type is not known.
 * - Both sides are built from the same files: a changed file that could not be read or parsed on either side counts on
 *   neither, so an edge is never new or removed because a side went unread. Renamed files and moved or renamed
 *   definitions (lib/moved-symbols.ts) keep their node: their edges compare as the same.
 * - New import cycles: a strongly connected group of modules on the head side that was not one group at the base.
 * - Bounded: at most `GRAPH_CAPS.modules` modules and `GRAPH_CAPS.functions` functions are shown, the changed part
 *   first and then one hop of context, and the view says what it left out.
 * - The Explanation's overview has its own, smaller view (`overviewView`): only what changed, without test files, with
 *   widely imported modules (hubs) noted rather than drawn, grouped by folder or shown as a list past `OVERVIEW_CAPS`.
 *
 * Pure: the main process reads the files (src/dependency-graph-service.ts) and a worker parses and builds
 * (src/dependency-graph-worker.ts).
 */

export const GRAPH_CAPS = {
  /** Modules and functions a view shows. */
  modules: 40,
  functions: 60,
  /** Changed files read; past it, the rest are left out with a note. */
  changedFiles: 200,
  /** Unchanged files read for their definitions and imports (one hop). */
  neighbours: 40,
  /** Folders listed to resolve imports. */
  folders: 80,
  /** Files read from one Go package. */
  packageFiles: 20,
  /** New cycles named. */
  cycles: 5,
  /** Files longer than this are not read. */
  fileCharacters: 500_000,
  /** Reading and parsing stop after this long; what was read is shown, with a note. */
  budgetMs: 20_000,
};
export type GraphCaps = typeof GRAPH_CAPS;

// ── Request ─────────────────────────────────────────────────────────────────

export interface DependencyGraphFile {
  path: string;
  previousPath?: string;
  status: string;
}
export interface DependencyGraphRequest {
  url: string;
  baseRepo?: string;
  headRepo?: string;
  baseSha: string;
  headSha: string;
  files: DependencyGraphFile[];
  /** Read without the reader asking (an Explanation opening): background priority and the automatic budget. */
  automatic?: boolean;
}

/** A request's identity: one graph per PR and base and head commit. */
export const dependencyGraphKey = (request: Pick<DependencyGraphRequest, 'url' | 'baseSha' | 'headSha'>) =>
  `${request.url}\u0000${request.baseSha}\u0000${request.headSha}`;

/** The request as IPC delivered it, checked: strings of sane length and at most 3,000 files. Throws otherwise. */
export function readDependencyGraphRequest(raw: unknown): DependencyGraphRequest {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const text = (v: unknown, max = 4096) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined);
  const url = text(value.url);
  const baseSha = text(value.baseSha, 200);
  const headSha = text(value.headSha, 200);
  if (!url || !baseSha || !headSha || !Array.isArray(value.files) || value.files.length > 3000)
    throw new Error('The PR revision is missing. Reopen the PR.');
  const files = value.files.map((file: unknown) => {
    const f = file && typeof file === 'object' ? (file as Record<string, unknown>) : {};
    const path = text(f.path);
    const status = text(f.status, 40);
    if (!path || !status) throw new Error('The PR revision is missing. Reopen the PR.');
    const previousPath = text(f.previousPath);
    return { path, status, ...(previousPath ? { previousPath } : {}) };
  });
  const baseRepo = text(value.baseRepo, 300);
  const headRepo = text(value.headRepo, 300);
  return { url, baseSha, headSha, files, ...(baseRepo ? { baseRepo } : {}), ...(headRepo ? { headRepo } : {}), ...(value.automatic === true ? { automatic: true } : {}) };
}

// ── Result ──────────────────────────────────────────────────────────────────

export type GraphNodeStatus = 'added' | 'removed' | 'moved' | 'changed' | 'context';
export interface GraphNode {
  id: string;
  /** A file name, a package folder, or `Store.save()`. */
  label: string;
  /** Its folder, or the file a definition is in. */
  detail?: string;
  /** Where it links: the file on the head side, and the line. Absent for a node that is gone. */
  path?: string;
  line?: number;
  status: GraphNodeStatus;
  /** Where a moved node was: a path, or a file name for a definition. */
  movedFrom?: string;
  /** A definition renamed in its file: `movedFrom` is its old name. */
  renamed?: true;
  cycle?: boolean;
}
export interface GraphEdge {
  from: string;
  to: string;
  status: 'added' | 'removed' | 'unchanged';
  /** On a new import cycle. */
  cycle?: boolean;
  /** An overview edge between two folders: how many imports (or calls) it stands for, when more than one. */
  count?: number;
}
export interface GraphView {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Nodes and edges with any part in the PR's graph, before the cap. */
  total: { nodes: number; edges: number };
  /** Left out by the cap. */
  omitted: { nodes: number; edges: number };
  added: number;
  removed: number;
  /** Of `added` and `removed`, the edges to or from a test file (Changes' Show tests counts without them). */
  tests?: { added: number; removed: number };
}
export interface DependencyGraph {
  modules: GraphView;
  calls: GraphView;
  /** New import cycles, as module labels in order, the first repeated at the end. */
  cycles: string[][];
  stats: {
    /** Changed files whose imports changed. */
    importFiles: number;
    /** Definitions that moved from one file to another. */
    movedBetweenFiles: number;
    /** Calls left out: their name resolved to more than one definition, or to none in the repository. */
    ambiguousCalls: number;
    unresolvedCalls: number;
  };
  /** The languages read. */
  languages: GraphLanguage[];
  /** What was left out, and why. */
  notes: string[];
  /**
   * The Explanation's overview shows it: outside test files, imports changed in 3 or more files or definitions moved
   * between files, and its overview view has a change to show.
   */
  overview: boolean;
  /** What the Explanation's overview shows of each view (`overviewView`). */
  overviewViews: { modules: OverviewView; calls: OverviewView };
  /** Cut short (the time budget, or files that were not parsed in time): shown, never kept, and read again next time. */
  partial?: true;
}

export const emptyGraph = (notes: string[] = []): DependencyGraph => ({
  modules: emptyView(),
  calls: emptyView(),
  cycles: [],
  stats: { importFiles: 0, movedBetweenFiles: 0, ambiguousCalls: 0, unresolvedCalls: 0 },
  languages: [],
  notes,
  overview: false,
  overviewViews: { modules: emptyOverview(), calls: emptyOverview() },
});
const emptyView = (): GraphView => ({ nodes: [], edges: [], total: { nodes: 0, edges: 0 }, omitted: { nodes: 0, edges: 0 }, added: 0, removed: 0 });
const emptyOverview = (): OverviewView => ({ shape: 'graph', nodes: [], edges: [], counted: { nodes: [], edges: [] }, tests: 0, notes: [] });

// ── Paths ───────────────────────────────────────────────────────────────────

export const dirname = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** `a/b/../c` → `a/c`; undefined when it climbs above the root. */
function normalize(path: string): string | undefined {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return undefined;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}
const join = (...parts: string[]) => normalize(parts.filter(Boolean).join('/'));

/** A Go package's node id: its folder with a slash, `./` at the root. */
export const goPackageId = (dir: string) => (dir ? `${dir}/` : './');
const isGoSource = (path: string) => path.endsWith('.go') && !path.endsWith('_test.go');

/** The files known on one side: the listed folders' files, with the PR's adds and removals applied. */
export interface SideFiles {
  has(path: string): boolean;
  inDir(dir: string): string[];
}
export function sideFiles(paths: Iterable<string>): SideFiles {
  const all = new Set(paths);
  const dirs = new Map<string, string[]>();
  for (const path of all) {
    const dir = dirname(path);
    const list = dirs.get(dir) ?? [];
    list.push(path);
    dirs.set(dir, list);
  }
  return { has: (path) => all.has(path), inDir: (dir) => dirs.get(dir) ?? [] };
}

// ── Import resolution ───────────────────────────────────────────────────────

/** A Go module: the folder its go.mod is in and the module path it declares. */
export interface GoModule {
  dir: string;
  module: string;
}

/** What an import resolves to: a module, and what each local name binds in it. */
export interface Resolved {
  module: string;
  /** Local name → the whole module, or one name in it. */
  binds: [local: string, target: { module: true } | { item: string }][];
}

const SCRIPT_ALT = /\.(?:js|jsx|mjs|cjs)$/;
/** The files a relative script import may name, in the order TypeScript and bundlers try them. */
export function scriptCandidates(from: string, spec: string): string[] {
  if (!spec.startsWith('.')) return [];
  const base = join(dirname(from), spec);
  if (base === undefined) return [];
  const out = TS_EXTENSIONS.map((extension) => base + extension);
  // ESM TypeScript writes `./store.js` for `store.ts`.
  if (SCRIPT_ALT.test(base)) {
    const bare = base.replace(SCRIPT_ALT, '');
    out.push(...['.ts', '.tsx', '.mts', '.cts'].map((extension) => bare + extension));
  }
  return out;
}

/** The roots an absolute Python import is looked up from: the repository, `src/`, and the file's top folder. */
function pythonRoots(from: string): string[] {
  const top = from.includes('/') ? from.slice(0, from.indexOf('/')) : '';
  return [...new Set(['', 'src', top, top && `${top}/src`])];
}
/** The base folder and dotted rest of a Python module name, relative or absolute. */
function pythonParts(from: string, module: string): { roots: string[]; rest: string } | undefined {
  const dots = /^\.*/.exec(module)?.[0].length ?? 0;
  if (!dots) return { roots: pythonRoots(from), rest: module };
  let dir: string | undefined = dirname(from);
  for (let i = 1; i < dots; i++) {
    if (!dir) return undefined;
    dir = dirname(dir);
  }
  return { roots: [dir], rest: module.slice(dots) };
}
/** Each root's two candidates for a Python module: `a/b.py` and `a/b/__init__.py`. */
export function pythonCandidates(from: string, module: string): string[][] {
  const parts = pythonParts(from, module);
  if (!parts) return [];
  return parts.roots.flatMap((root) => {
    const base = join(root, parts.rest.replace(/\./g, '/'));
    if (base === undefined) return [];
    return [parts.rest ? [`${base}.py`, `${base ? `${base}/` : ''}__init__.py`] : [`${base ? `${base}/` : ''}__init__.py`]];
  });
}
/** One Python module, or undefined: none exists, or more than one root has it (ambiguous). */
function resolvePython(from: string, module: string, files: SideFiles): string | undefined {
  const found = new Set<string>();
  for (const pair of pythonCandidates(from, module)) {
    const existing = pair.filter((path) => files.has(path));
    // `a.py` beside a package `a/`: not told apart.
    if (existing.length > 1) return undefined;
    if (existing[0]) found.add(existing[0]);
  }
  return found.size === 1 ? [...found][0] : undefined;
}
const pythonChild = (module: string, name: string) => (module.endsWith('.') ? module + name : `${module}.${name}`);

/** The `src` folder a Rust file's crate starts at, or undefined outside one. */
function rustSrc(from: string): string | undefined {
  const parts = from.split('/');
  const index = parts.lastIndexOf('src');
  return index < 0 || index === parts.length - 1 ? undefined : parts.slice(0, index + 1).join('/');
}
/** A Rust file's module path within its crate: `src/a/b.rs` → [a, b]; `src/a/mod.rs` → [a]; `src/lib.rs` → []. */
function rustModulePath(from: string, src: string): string[] {
  const rest = from.slice(src.length + 1).replace(/\.rs$/, '').split('/');
  if (rest.length === 1 && (rest[0] === 'lib' || rest[0] === 'main')) return [];
  if (rest.at(-1) === 'mod') rest.pop();
  return rest;
}
/** The folder a Rust file's child modules are in. */
function rustChildDir(from: string): string {
  const name = basename(from);
  return name === 'mod.rs' || name === 'lib.rs' || name === 'main.rs' ? dirname(from) : from.replace(/\.rs$/, '');
}
/** The candidates for a Rust module path: its root file, or `a/b.rs` and `a/b/mod.rs`. */
function rustModuleFiles(from: string, src: string, segments: readonly string[]): string[] {
  if (!segments.length) return basename(from) === 'main.rs' && dirname(from) === src ? [`${src}/main.rs`] : [`${src}/lib.rs`, `${src}/main.rs`];
  const base = `${src}/${segments.join('/')}`;
  return [`${base}.rs`, `${base}/mod.rs`];
}
/** A `use` path's module segments from the crate root, or undefined for a path outside the crate. */
function rustAbsolute(from: string, src: string, path: string): string[] | undefined {
  const segments = path.split('::').filter(Boolean);
  const here = rustModulePath(from, src);
  if (segments[0] === 'crate') return segments.slice(1);
  if (segments[0] === 'self') return [...here, ...segments.slice(1)];
  if (segments[0] === 'super') {
    const base = [...here];
    let i = 0;
    for (; segments[i] === 'super'; i++) {
      if (!base.length) return undefined;
      base.pop();
    }
    return [...base, ...segments.slice(i)];
  }
  return undefined;
}
/** Every candidate file a Rust path may resolve to, longest first, for the folder listing. */
export function rustCandidates(from: string, path: string, mod = false): string[] {
  const src = rustSrc(from);
  if (!src) return [];
  if (mod) {
    const base = `${rustChildDir(from)}/${path}`;
    return [`${base}.rs`, `${base}/mod.rs`];
  }
  const segments = rustAbsolute(from, src, path);
  if (!segments) return [];
  const out: string[] = [];
  for (let k = segments.length; k >= 0; k--) out.push(...rustModuleFiles(from, src, segments.slice(0, k)));
  return out;
}
/** The module file a Rust path names and the segments after it, or undefined (outside the crate, or ambiguous). */
function resolveRust(from: string, path: string, files: SideFiles, mod = false): { module: string; rest: string[] } | undefined {
  const src = rustSrc(from);
  if (!src) return undefined;
  if (mod) {
    const existing = rustCandidates(from, path, true).filter((file) => files.has(file));
    return existing.length === 1 ? { module: existing[0], rest: [] } : undefined;
  }
  const segments = rustAbsolute(from, src, path);
  if (!segments) return undefined;
  for (let k = segments.length; k >= 0; k--) {
    const existing = rustModuleFiles(from, src, segments.slice(0, k)).filter((file) => files.has(file));
    if (k > 0 && existing.length > 1) return undefined;
    if (existing[0]) return { module: existing[0], rest: segments.slice(k) };
  }
  return undefined;
}

/** The folder of the Go package an import path names, by the longest module path that holds it. */
function goPackageDir(path: string, modules: readonly GoModule[]): string | undefined {
  let best: GoModule | undefined;
  for (const module of modules)
    if ((path === module.module || path.startsWith(`${module.module}/`)) && (!best || module.module.length > best.module.length)) best = module;
  if (!best) return undefined;
  return join(best.dir, path.slice(best.module.length + 1)) ?? undefined;
}

/** The files the listing needs to know about to resolve a file's imports: their folders get listed. */
export function importCandidates(path: string, language: GraphLanguage, facts: Pick<FileFacts, 'imports'>, goModules: readonly GoModule[]): string[] {
  const out: string[] = [];
  for (const fact of facts.imports) {
    switch (language) {
      case 'typescript':
      case 'tsx':
      case 'javascript':
        out.push(...scriptCandidates(path, fact.module));
        break;
      case 'python':
        out.push(...pythonCandidates(path, fact.module).flat());
        if (fact.names.some(([, imported]) => imported === '@package')) out.push(...pythonCandidates(path, fact.module.split('.')[0]).flat());
        for (const [, imported] of fact.names) if (imported !== '*' && imported !== '@package') out.push(...pythonCandidates(path, pythonChild(fact.module, imported)).flat());
        break;
      case 'go': {
        const dir = goPackageDir(fact.module, goModules);
        if (dir !== undefined) out.push(`${dir ? `${dir}/` : ''}x.go`);
        break;
      }
      case 'rust':
        out.push(...rustCandidates(path, fact.module, fact.mod));
        break;
    }
  }
  if (language === 'go') out.push(path);
  return out;
}

/** A file's module node: the file, or a Go file's package. */
export const moduleOf = (path: string, language: GraphLanguage) => (language === 'go' ? goPackageId(dirname(path)) : path);

/** What one import resolves to on a side: its modules and bindings. Empty when it names nothing in the repository. */
export function resolveImport(from: string, language: GraphLanguage, fact: ImportFact, files: SideFiles, goModules: readonly GoModule[]): Resolved[] {
  switch (language) {
    case 'typescript':
    case 'tsx':
    case 'javascript': {
      const target = scriptCandidates(from, fact.module).find((path) => files.has(path));
      if (!target) return [];
      return [{ module: target, binds: fact.names.map(([local, imported]) => [local, imported === '*' ? { module: true } : { item: imported }]) }];
    }
    case 'python': {
      const out: Resolved[] = [];
      const module = resolvePython(from, fact.module, files);
      if (fact.names.length === 1 && (fact.names[0][1] === '*' || fact.names[0][1] === '@package')) {
        // `import a.b` imports a.b and binds a; `import a.b as c` binds c to a.b.
        if (!module) return [];
        const [local, kind] = fact.names[0];
        if (kind === '*') return [{ module, binds: [[local, { module: true }]] }];
        const top = resolvePython(from, fact.module.split('.')[0], files);
        out.push({ module, binds: [] });
        if (top) out.push({ module: top, binds: [[local, { module: true }]] });
        return out;
      }
      const items: Resolved['binds'] = [];
      for (const [local, imported] of fact.names) {
        // `from pkg import mod`: a submodule when one exists, else a name in pkg.
        const child = resolvePython(from, pythonChild(fact.module, imported), files);
        if (child) out.push({ module: child, binds: [[local, { module: true }]] });
        else if (module) items.push([local, { item: imported }]);
      }
      if (module && (items.length || fact.wildcard || !fact.names.length)) out.push({ module, binds: items });
      return out;
    }
    case 'go': {
      const dir = goPackageDir(fact.module, goModules);
      if (dir === undefined || !files.inDir(dir).some(isGoSource)) return [];
      return [{ module: goPackageId(dir), binds: fact.names.map(([local]) => [local, { module: true }]) }];
    }
    case 'rust': {
      const found = resolveRust(from, fact.module, files, fact.mod);
      if (!found) return [];
      const binds: Resolved['binds'] = [];
      const local = fact.names[0]?.[0];
      if (local && local !== 'self') {
        if (!found.rest.length) binds.push([local, { module: true }]);
        else if (found.rest.length === 1) binds.push([local, { item: found.rest[0] }]);
      } else if (local === 'self' || fact.module.endsWith('::self')) binds.push([fact.module.split('::').filter((s) => s !== 'self').pop() ?? '', { module: true }]);
      return [{ module: found.module, binds }];
    }
  }
}

// ── Building ────────────────────────────────────────────────────────────────

/** One file of a side: its path there, the path the graph knows it by (the head path), and what it says. */
export interface SideFile {
  path: string;
  /** The head path: a renamed file's base side is known by its new path. */
  canonical: string;
  language: GraphLanguage;
  facts: FileFacts;
  /** A file the PR changes: its calls are read. */
  changed: boolean;
}

/** A changed file and its two sides' facts: null when a side exists and could not be read or parsed. */
export interface ChangedFileFacts {
  path: string;
  previousPath?: string;
  status: string;
  language: GraphLanguage;
  before?: FileFacts | null;
  after?: FileFacts | null;
}

/** A moved or renamed definition, as lib/moved-symbols.ts matched it: the paths and labels on each side. */
export interface GraphMove {
  from: { path: string; label: string; name: string };
  to: { path: string; label: string; name: string };
  /** A class, struct or other type moved: its methods move with it. */
  type?: boolean;
}

export interface GraphBuildInput {
  changed: ChangedFileFacts[];
  /** Unchanged files: the same on both sides. */
  neighbours: { path: string; language: GraphLanguage; facts: FileFacts }[];
  /** The files known on each side (listed folders, the PR's changes applied). */
  files: { base: string[]; head: string[] };
  goModules?: GoModule[];
  moves?: GraphMove[];
  /** Go packages not every file of which was read: their imports are not compared. */
  partialPackages?: string[];
  notes?: string[];
  caps?: Partial<GraphCaps>;
}

/** A side's own copy of a file's definitions: files with the same text share their facts (the parse cache). */
const own = (facts: FileFacts): FileFacts => ({ ...facts, definitions: facts.definitions.map((definition) => ({ ...definition })) });
/** A file the PR adds: added, or copied from another (whose source stays). */
export const isNewStatus = (status: string) => status === 'added' || status === 'copied';
/** Only a rename moves a file: a copy leaves its source in place. */
export const isRenamed = (file: { status: string; previousPath?: string; path: string }) =>
  file.status === 'renamed' && !!file.previousPath && file.previousPath !== file.path;
const removedStatus = (status: string) => status === 'removed' || status === 'deleted';
const qualifiedOf = (label: string) => label.replace(/\(\)$/, '');
const callId = (path: string, qualified: string) => `${path}#${qualified}`;
const key = (from: string, to: string) => `${from}\u0000${to}`;

interface SideGraph {
  modules: Map<string, Set<string>>;
  calls: Map<string, Set<string>>;
  /** Call nodes: where each definition is. */
  definitions: Map<string, { path: string; canonical: string; line: number; label: string }>;
  /** Every definition id read on the side, called or not. */
  known: Map<string, { path: string; canonical: string; line: number; label: string }>;
  /** Module nodes: a file to link. */
  moduleFiles: Map<string, string>;
  /** Calls left out, as (caller, qualifier.name) pairs: one call counts once, whichever sides make it. */
  ambiguous: Set<string>;
  unresolved: Set<string>;
}

interface ModuleScope {
  /** Top-level functions and every definition, by name, in the module (a Go package's files together). */
  functions: Map<string, DefinitionFact[]>;
  methods: Map<string, DefinitionFact[]>;
  types: Set<string>;
  /** Where each definition is. */
  where: Map<DefinitionFact, SideFile>;
}

function addEdge(map: Map<string, Set<string>>, from: string, to: string) {
  if (from === to) return;
  let set = map.get(from);
  if (!set) {
    set = new Set();
    map.set(from, set);
  }
  set.add(to);
}

function buildSide(files: readonly SideFile[], known: SideFiles, goModules: readonly GoModule[], partial: ReadonlySet<string>): SideGraph {
  const side: SideGraph = { modules: new Map(), calls: new Map(), definitions: new Map(), known: new Map(), moduleFiles: new Map(), ambiguous: new Set(), unresolved: new Set() };
  // Each module's scope: a file's own definitions; a Go package's across its files.
  const scopes = new Map<string, ModuleScope>();
  const scopeOf = (module: string) => {
    let scope = scopes.get(module);
    if (!scope) {
      scope = { functions: new Map(), methods: new Map(), types: new Set(), where: new Map() };
      scopes.set(module, scope);
    }
    return scope;
  };
  const push = (map: Map<string, DefinitionFact[]>, name: string, definition: DefinitionFact) => map.set(name, [...(map.get(name) ?? []), definition]);
  for (const file of files) {
    const module = moduleOf(file.path, file.language);
    if (!side.moduleFiles.has(module) || file.changed) side.moduleFiles.set(module, file.canonical);
    const scope = scopeOf(module);
    for (const definition of file.facts.definitions) {
      scope.where.set(definition, file);
      if (definition.kind === 'type') scope.types.add(definition.name);
      else if (definition.kind === 'function') push(scope.functions, definition.name, definition);
      else if (definition.kind === 'method') push(scope.methods, `${definition.owner ?? ''}.${definition.name}`, definition);
    }
  }
  // A definition's node id; undefined for one whose qualified name is not unique in its file (overloads, copies).
  const counts = new Map<string, number>();
  for (const file of files) for (const d of file.facts.definitions) if (d.kind !== 'type') counts.set(callId(file.canonical, d.qualified), (counts.get(callId(file.canonical, d.qualified)) ?? 0) + 1);
  for (const file of files)
    for (const d of file.facts.definitions)
      if (d.kind !== 'type' && counts.get(callId(file.canonical, d.qualified)) === 1)
        side.known.set(callId(file.canonical, d.qualified), { path: file.path, canonical: file.canonical, line: d.start, label: d.label });
  const idOf = (definition: DefinitionFact, file: SideFile) => {
    const id = callId(file.canonical, definition.qualified);
    return counts.get(id) === 1 ? id : undefined;
  };
  const fileResolved = new Map<SideFile, Resolved[]>();
  for (const file of files) {
    const from = moduleOf(file.path, file.language);
    const resolved = file.facts.imports.flatMap((fact) => resolveImport(file.path, file.language, fact, known, goModules));
    fileResolved.set(file, resolved);
    if (file.facts.errors || partial.has(from)) continue;
    for (const target of resolved) addEdge(side.modules, from, target.module);
  }
  // Calls: only from the changed files' definitions.
  for (const file of files) {
    if (!file.changed || file.facts.errors) continue;
    const module = moduleOf(file.path, file.language);
    const scope = scopeOf(module);
    const resolved = fileResolved.get(file) ?? [];
    const bindings = new Map<string, { module: string; item?: string }[]>();
    for (const target of resolved)
      for (const [local, bound] of target.binds) bindings.set(local, [...(bindings.get(local) ?? []), { module: target.module, ...('item' in bound ? { item: bound.item } : {}) }]);
    // Names bound by an import outside the repository: a bare call to one is not this repository's.
    const outside = new Set<string>();
    let unknownWildcard = false;
    for (const fact of file.facts.imports) {
      const found = resolveImport(file.path, file.language, fact, known, goModules);
      if (fact.wildcard && !found.length) unknownWildcard = true;
      for (const [local] of fact.names) if (!bindings.has(local)) outside.add(local);
    }
    const wildcards = file.facts.imports.filter((fact) => fact.wildcard).flatMap((fact) => resolveImport(file.path, file.language, fact, known, goModules).map((target) => target.module));
    const callers = file.facts.definitions.filter((d) => d.kind !== 'type');
    const callerAt = (line: number) => {
      let best: DefinitionFact | undefined;
      for (const d of callers) if (d.start <= line && d.end >= line && (!best || d.end - d.start < best.end - best.start)) best = d;
      return best;
    };
    const topLevel = (target: string, name: string) => (scopes.get(target)?.functions.get(name) ?? []).filter((d) => !d.nested);
    const methodsOf = (target: string, owner: string, name: string) => scopes.get(target)?.methods.get(`${owner}.${name}`) ?? [];
    const candidates = (call: CallFact, caller: DefinitionFact): DefinitionFact[] | 'outside' => {
      const q = call.qualifier;
      if (!q) {
        if (outside.has(call.name)) return 'outside';
        const local = scope.functions.get(call.name) ?? [];
        const imported = (bindings.get(call.name) ?? []).flatMap((bound) => (bound.item ? topLevel(bound.module, bound.item) : []));
        const starred = wildcards.flatMap((target) => topLevel(target, call.name));
        if (unknownWildcard && !local.length) return [];
        return [...local, ...imported, ...starred];
      }
      if (q === 'this' || q === 'self' || q === 'Self' || q === 'cls') return caller.owner ? methodsOf(module, caller.owner, call.name) : [];
      if (file.language === 'rust' && q.includes('::')) {
        const found = resolveRust(file.path, q, known);
        if (!found) return 'outside';
        if (!found.rest.length) return topLevel(found.module, call.name);
        return found.rest.length === 1 ? methodsOf(found.module, found.rest[0], call.name) : [];
      }
      const bound = bindings.get(q);
      if (bound?.length)
        return bound.flatMap((target) => (target.item ? methodsOf(target.module, target.item, call.name) : topLevel(target.module, call.name)));
      if (outside.has(q)) return 'outside';
      // A type of this module: a static method or an associated function.
      if (scope.types.has(q)) return methodsOf(module, q, call.name);
      return 'outside';
    };
    for (const call of file.facts.calls) {
      const caller = callerAt(call.line);
      if (!caller) continue;
      const from = idOf(caller, file);
      if (!from) continue;
      const found = candidates(call, caller);
      if (found === 'outside') continue;
      const unique = [...new Set(found)];
      const pair = `${from}\u0000${call.qualifier ?? ''}.${call.name}`;
      if (unique.length !== 1) {
        if (unique.length > 1) side.ambiguous.add(pair);
        else side.unresolved.add(pair);
        continue;
      }
      const target = unique[0];
      const where = scopes.get(moduleOfDefinition(scopes, target))?.where.get(target);
      const to = where && idOf(target, where);
      if (!where || !to) {
        side.ambiguous.add(pair);
        continue;
      }
      addEdge(side.calls, from, to);
      for (const [id, d, f] of [
        [from, caller, file],
        [to, target, where],
      ] as const)
        if (!side.definitions.has(id)) side.definitions.set(id, { path: f.path, canonical: f.canonical, line: d.start, label: d.label });
    }
  }
  return side;
}
const moduleOfDefinition = (scopes: Map<string, ModuleScope>, definition: DefinitionFact) => {
  for (const [module, scope] of scopes) if (scope.where.has(definition)) return module;
  return '';
};

/** Strongly connected groups of two or more nodes (Tarjan). */
export function stronglyConnected(edges: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const out: string[][] = [];
  const nodes = new Set<string>([...edges.keys(), ...[...edges.values()].flatMap((set) => [...set])]);
  const visit = (node: string) => {
    indices.set(node, index);
    low.set(node, index);
    index++;
    stack.push(node);
    onStack.add(node);
    for (const next of edges.get(node) ?? []) {
      if (!indices.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0));
      } else if (onStack.has(next)) low.set(node, Math.min(low.get(node) ?? 0, indices.get(next) ?? 0));
    }
    if (low.get(node) === indices.get(node)) {
      const group: string[] = [];
      for (;;) {
        const top = stack.pop() as string;
        onStack.delete(top);
        group.push(top);
        if (top === node) break;
      }
      if (group.length > 1) out.push(group.sort());
    }
  };
  for (const node of [...nodes].sort()) if (!indices.has(node)) visit(node);
  return out;
}

/** A shortest path from `start` to `goal` over edges inside `within`. */
function pathWithin(edges: ReadonlyMap<string, ReadonlySet<string>>, start: string, goal: string, within: ReadonlySet<string>): string[] | undefined {
  const previous = new Map<string, string>([[start, start]]);
  const queue = [start];
  while (queue.length) {
    const node = queue.shift() as string;
    if (node === goal) {
      const path = [goal];
      while (path[0] !== start) path.unshift(previous.get(path[0]) as string);
      return path;
    }
    for (const next of [...(edges.get(node) ?? [])].sort())
      if (within.has(next) && !previous.has(next)) {
        previous.set(next, node);
        queue.push(next);
      }
  }
  return undefined;
}

/**
 * The import cycles the head has and the base did not: each head group whose modules were not one group at the base,
 * as a path through it, preferring a new edge. Each path ends where it starts.
 */
export function newCycles(base: ReadonlyMap<string, ReadonlySet<string>>, head: ReadonlyMap<string, ReadonlySet<string>>, limit = GRAPH_CAPS.cycles): string[][] {
  const baseGroup = new Map<string, number>();
  stronglyConnected(base).forEach((group, i) => group.forEach((node) => baseGroup.set(node, i)));
  const out: string[][] = [];
  for (const group of stronglyConnected(head)) {
    const first = baseGroup.get(group[0]);
    if (first !== undefined && group.every((node) => baseGroup.get(node) === first)) continue;
    const within = new Set(group);
    let path: string[] | undefined;
    for (const from of group)
      for (const to of [...(head.get(from) ?? [])].sort()) {
        if (path || !within.has(to) || base.get(from)?.has(to)) continue;
        const back = pathWithin(head, to, from, within);
        if (back) path = [from, ...back];
      }
    if (!path) {
      const back = pathWithin(head, [...(head.get(group[0]) ?? [])].find((to) => within.has(to)) ?? group[0], group[0], within);
      path = back ? [group[0], ...back] : [...group, group[0]];
    }
    out.push(path);
    if (out.length >= limit) break;
  }
  return out;
}

/** The base graph with each node known by its head id. */
function remap(edges: ReadonlyMap<string, ReadonlySet<string>>, alias: (id: string) => string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [from, tos] of edges) for (const to of tos) addEdge(out, alias(from), alias(to));
  return out;
}
const edgeKeys = (edges: ReadonlyMap<string, ReadonlySet<string>>) => {
  const out = new Set<string>();
  for (const [from, tos] of edges) for (const to of tos) out.add(key(from, to));
  return out;
};

/**
 * One view of the graph, capped: the changed part (new and removed edges, moved nodes, cycles) first, ranked by how
 * much changed at each node, then one hop of unchanged context, until `cap` nodes.
 */
export function capView(nodes: ReadonlyMap<string, Omit<GraphNode, 'id'>>, edges: readonly GraphEdge[], cap: number, seed: readonly string[] = []): GraphView {
  const changedDegree = new Map<string, number>();
  const bump = (id: string, by = 1) => changedDegree.set(id, (changedDegree.get(id) ?? 0) + by);
  for (const edge of edges)
    if (edge.status !== 'unchanged') {
      bump(edge.from, edge.cycle ? 3 : 1);
      bump(edge.to, edge.cycle ? 3 : 1);
    }
  for (const [id, node] of nodes) if ((node.status === 'moved' || node.cycle) && edges.some((e) => e.from === id || e.to === id)) bump(id, 2);
  let core = [...changedDegree.keys()];
  if (!core.length) core = seed.filter((id) => edges.some((e) => e.from === id || e.to === id));
  core.sort((a, b) => (changedDegree.get(b) ?? 0) - (changedDegree.get(a) ?? 0) || a.localeCompare(b));
  const kept = new Set(core.slice(0, cap));
  const involved = new Set<string>();
  for (const edge of edges) {
    involved.add(edge.from);
    involved.add(edge.to);
  }
  // One hop of context: unchanged neighbours of the changed part, most connected first.
  const context = new Map<string, number>();
  for (const edge of edges) {
    if (edge.status !== 'unchanged') continue;
    if (kept.has(edge.from) && !kept.has(edge.to)) context.set(edge.to, (context.get(edge.to) ?? 0) + 1);
    if (kept.has(edge.to) && !kept.has(edge.from)) context.set(edge.from, (context.get(edge.from) ?? 0) + 1);
  }
  for (const [id] of [...context].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    if (kept.size >= cap) break;
    kept.add(id);
  }
  const shownEdges = edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to));
  // Edges in a reading order: new first, then removed, then the rest.
  const rank = { added: 0, removed: 1, unchanged: 2 } as const;
  shownEdges.sort((a, b) => rank[a.status] - rank[b.status] || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const shownNodes = [...kept]
    .filter((id) => nodes.has(id))
    .map((id): GraphNode => ({ id, ...(nodes.get(id) as Omit<GraphNode, 'id'>) }))
    .sort((a, b) => a.id.localeCompare(b.id));
  // Context relative to the changed part: nodes that only reach it through what was left out are not counted twice.
  const reachable = new Set<string>(core);
  for (const edge of edges)
    if (core.includes(edge.from) || core.includes(edge.to)) {
      reachable.add(edge.from);
      reachable.add(edge.to);
    }
  const candidateEdges = edges.filter((edge) => reachable.has(edge.from) && reachable.has(edge.to));
  const testEdges = edges.filter((edge) => edge.status !== 'unchanged' && (isTestNode(edge.from) || isTestNode(edge.to)));
  const testAdded = testEdges.filter((edge) => edge.status === 'added').length;
  const testRemoved = testEdges.length - testAdded;
  return {
    nodes: shownNodes,
    edges: shownEdges,
    total: { nodes: involved.size, edges: edges.length },
    omitted: { nodes: Math.max(0, reachable.size - shownNodes.length), edges: Math.max(0, candidateEdges.length - shownEdges.length) },
    added: edges.filter((edge) => edge.status === 'added').length,
    removed: edges.filter((edge) => edge.status === 'removed').length,
    ...(testAdded + testRemoved ? { tests: { added: testAdded, removed: testRemoved } } : {}),
  };
}

// ── The overview's view ────────────────────────────────────────────────────

export const OVERVIEW_CAPS = {
  /** Nodes and edges the overview draws; past either, modules group by folder, and past that it shows a list. */
  nodes: 14,
  edges: 16,
  /**
   * A node with this many unchanged incoming edges is a hub (a logger, a settings module): the overview notes the
   * changed edges into it ("also imports log.ts") rather than drawing them, unless one of its own edges changed.
   */
  hub: 8,
  /** Hub notes named one by one; the rest are counted. */
  hubNotes: 6,
  /** Names in one hub note (the nodes, and the hubs), past which it says "and N more". */
  noteNames: 4,
  /** The list shown when it is too large to draw: at most this many nodes and edges, then "N more not listed". */
  listNodes: 200,
  listEdges: 300,
};
export type OverviewCaps = typeof OVERVIEW_CAPS;

/** The file a node stands for: a module's path, a file in a Go package's folder, a definition's file. */
export function nodeFile(id: string): string {
  const hash = id.indexOf('#');
  if (hash >= 0) return id.slice(0, hash);
  if (id.endsWith('/')) return id === './' ? 'package.go' : `${id}package.go`;
  return id;
}
/** A node in a test file, by the rules Changes uses to mark tests (lib/file-kinds.ts). */
export const isTestNode = (id: string) => pathFileKinds(nodeFile(id)).test.value;

/** A view without its test files: their nodes, and the edges to or from them (Changes' Show tests switch). */
export function withoutTests(view: GraphView): GraphView {
  const edges = view.edges.filter((edge) => !isTestNode(edge.from) && !isTestNode(edge.to));
  // A context node only a test file reached goes too.
  const touched = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
  const nodes = view.nodes.filter((node) => !isTestNode(node.id) && (node.status !== 'context' || touched.has(node.id)));
  // The counts are the whole view's, before the cap, less its test edges.
  const { tests, ...rest } = view;
  return { ...rest, nodes, edges, added: view.added - (tests?.added ?? 0), removed: view.removed - (tests?.removed ?? 0) };
}

/** What the Explanation's overview shows of one view. */
export interface OverviewView {
  /** The changed part drawn as it is; grouped by folder (by file, for definitions); or too large to draw: a list. */
  shape: 'graph' | 'folders' | 'list';
  /** What it shows: the changed part, or its folders when grouped. */
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** What the summary counts: the changed part outside test files, with the edges noted at hubs. */
  counted: { nodes: GraphNode[]; edges: GraphEdge[] };
  /** Test files left out. */
  tests: number;
  /** Quiet lines under the summary: the grouping, the test files left out, and the edges noted at hubs. */
  notes: string[];
  /** The new cycles still whole without test files and hubs, as node ids, the first repeated at the end. */
  cycles?: string[][];
}

const folderOf = (id: string, view: 'modules' | 'calls') => (view === 'calls' ? nodeFile(id) : id.endsWith('/') ? dirname(id.slice(0, -1)) : dirname(id));
const tail = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * The Explanation's overview of one view (modules or calls), from the whole graph before `capView`'s cap: only what
 * changed, sized to read at a glance.
 *
 * - New and removed edges, edges on a new cycle, and moved nodes with their edges (drawn before and after the move),
 *   with the nodes at their ends. No unchanged edges and no context.
 * - Test files (`isTestNode`) are left out, nodes and edges, and counted in a note.
 * - A hub, a node with `caps.hub` or more unchanged incoming edges, is not drawn unless one of its own edges changed:
 *   the changed edges into it are counted in the summary and named in a note on the nodes they come from.
 * - Past `caps.nodes` nodes or `caps.edges` edges as drawn (folds closed, moves drawn), nodes group by folder (by file,
 *   for definitions): one node per folder with its count, edges joined with theirs. Still past it: a list.
 */
export function overviewView(
  nodes: ReadonlyMap<string, Omit<GraphNode, 'id'>>,
  edges: readonly GraphEdge[],
  view: 'modules' | 'calls',
  caps: OverviewCaps = OVERVIEW_CAPS,
  /** The graph's new cycles (node ids): those whose every edge is drawn are kept. */
  cycles: readonly string[][] = []
): OverviewView {
  const changed = (edge: GraphEdge) => edge.status !== 'unchanged' || !!edge.cycle;
  const unchangedIn = new Map<string, number>();
  const ownChange = new Set<string>();
  for (const edge of edges) {
    if (edge.status === 'unchanged') unchangedIn.set(edge.to, (unchangedIn.get(edge.to) ?? 0) + 1);
    if (changed(edge)) ownChange.add(edge.from);
  }
  const moved = new Set([...nodes].filter(([id, node]) => node.status === 'moved' && !isTestNode(id)).map(([id]) => id));
  const hub = (id: string) => (unchangedIn.get(id) ?? 0) >= caps.hub && !ownChange.has(id) && !moved.has(id);
  const tests = new Set<string>();
  // Counted by file: a call view's test nodes are definitions, several to a file.
  for (const [id, node] of nodes) if (node.status !== 'context' && isTestNode(id)) tests.add(nodeFile(id));
  const drawn: GraphEdge[] = [];
  const noted: GraphEdge[] = [];
  for (const edge of edges) {
    const touchesMoved = moved.has(edge.from) || moved.has(edge.to);
    if (!changed(edge) && !touchesMoved) continue;
    const testEnds = [edge.from, edge.to].filter(isTestNode);
    if (testEnds.length) {
      for (const id of testEnds) tests.add(nodeFile(id));
      continue;
    }
    // A hub's unchanged import of a moved node stays out with the hub.
    if (hub(edge.to) || hub(edge.from)) {
      if (changed(edge) && hub(edge.to)) noted.push(edge);
      continue;
    }
    drawn.push(edge);
  }
  const nodeList = (list: readonly GraphEdge[], extra: Iterable<string> = []) => {
    const ids = new Set<string>(extra);
    for (const edge of list) ids.add(edge.from).add(edge.to);
    return [...ids]
      .filter((id) => nodes.has(id))
      .sort()
      .map((id): GraphNode => ({ id, ...(nodes.get(id) as Omit<GraphNode, 'id'>) }));
  };
  const drawnMoved = [...moved].filter((id) => drawn.some((edge) => edge.from === id || edge.to === id));
  const shown = nodeList(drawn, drawnMoved);
  const counted = { nodes: nodeList([...drawn, ...noted], drawnMoved), edges: [...drawn, ...noted] };
  // A note names a node by its label, with its folder when another node has the same label ("audio/player.ts").
  const sameLabel = new Map<string, number>();
  for (const node of nodes.values()) sameLabel.set(node.label, (sameLabel.get(node.label) ?? 0) + 1);
  const labelOf = (id: string) => {
    const label = nodes.get(id)?.label ?? id;
    const folder = tail(folderOf(id, view));
    return (sameLabel.get(label) ?? 0) > 1 && folder && view === 'modules' ? `${folder}/${label}` : label;
  };

  // ── Notes ──
  const notes: string[] = [];
  if (tests.size) notes.push(`${tests.size} test ${tests.size === 1 ? 'file' : 'files'} left out.`);
  const verb = view === 'modules' ? { now: 'imports', stopped: 'stopped importing' } : { now: 'calls', stopped: 'stopped calling' };
  const byFrom = new Map<string, { added: string[]; removed: string[] }>();
  for (const edge of [...noted].sort((a, b) => labelOf(a.to).localeCompare(labelOf(b.to)))) {
    const entry = byFrom.get(edge.from) ?? { added: [], removed: [] };
    (edge.status === 'removed' ? entry.removed : entry.added).push(labelOf(edge.to));
    byFrom.set(edge.from, entry);
  }
  // A note names a few, then counts the rest: "a.ts, b.ts and 40 more". Each stays short (an export keeps 2,000 characters).
  const names = (list: string[]) =>
    list.length > caps.noteNames ? `${list.slice(0, caps.noteNames).join(', ')} and ${list.length - caps.noteNames} more` : list.join(', ');
  // Nodes that note the same hubs share a line: "a.ts, b.ts: also imports log.ts, errors.ts (new)".
  const lines = new Map<string, string[]>();
  for (const [from, { added, removed }] of byFrom) {
    const text = [added.length ? `also ${verb.now} ${names(added)} (new)` : '', removed.length ? `${verb.stopped} ${names(removed)}` : ''].filter(Boolean).join('; ');
    const same = lines.get(text);
    if (same) same.push(labelOf(from));
    else lines.set(text, [labelOf(from)]);
  }
  const ordered = [...lines].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  for (const [text, froms] of ordered.slice(0, caps.hubNotes)) notes.push(`${names(froms.sort())}: ${text}.`.slice(0, 1000));
  if (ordered.length > caps.hubNotes) {
    const rest = ordered.slice(caps.hubNotes).reduce((sum, [, froms]) => sum + froms.length, 0);
    const what = view === 'modules' ? ['module', 'modules', 'imports', 'import', 'shared modules'] : ['definition', 'definitions', 'calls', 'call', 'shared definitions'];
    notes.push(`${rest} more ${rest === 1 ? what[0] : what[1]} also ${rest === 1 ? what[2] : what[3]} ${what[4]}.`);
  }

  const result = (shape: OverviewView['shape'], shownNodes: GraphNode[], shownEdges: GraphEdge[], first: string[] = []): OverviewView => ({
    shape,
    nodes: shownNodes,
    edges: shownEdges,
    counted,
    tests: tests.size,
    notes: [...first, ...notes],
    ...(kept.length ? { cycles: kept } : {}),
  });
  const drawnKeys = new Set(drawn.map((edge) => key(edge.from, edge.to)));
  const kept = cycles.filter((cycle) => cycle.slice(1).every((to, i) => drawnKeys.has(key(cycle[i], to))));
  const fits = (n: GraphNode[], e: GraphEdge[]) => {
    const display = displayGraph({ view, nodes: n, edges: e });
    return display.nodes.length <= caps.nodes && display.edges.length <= caps.edges;
  };
  if (fits(shown, drawn)) return result('graph', shown, drawn);

  // ── Grouped by folder ──
  const groups = new Map<string, GraphNode[]>();
  for (const node of shown) {
    const key = folderOf(node.id, view);
    const members = groups.get(key);
    if (members) members.push(node);
    else groups.set(key, [node]);
  }
  // A file's group in the call view keeps the `file#` form, so the list and folds read its file as for a definition.
  const groupId = (key: string) => (view === 'calls' ? `${key}#` : `folder:${key}`);
  const inside = new Map<string, number>();
  const joined = new Map<string, GraphEdge>();
  for (const edge of drawn) {
    // A moved node's unchanged edges stay, joined: who imports or calls what moved.
    const from = folderOf(edge.from, view),
      to = folderOf(edge.to, view);
    if (from === to) {
      inside.set(from, (inside.get(from) ?? 0) + 1);
      continue;
    }
    const key = [from, to, edge.status].join('\u0000');
    const seen = joined.get(key);
    if (seen) {
      seen.count = (seen.count ?? 1) + 1;
      if (edge.cycle) seen.cycle = true;
    } else joined.set(key, { from: groupId(from), to: groupId(to), status: edge.status, ...(edge.cycle ? { cycle: true } : {}) });
  }
  const noun = view === 'modules' ? ['module', 'modules'] : ['definition', 'definitions'];
  const inner = view === 'modules' ? ['import', 'imports'] : ['call', 'calls'];
  const folders = [...groups]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, members]): GraphNode => {
      const statuses = new Set(members.map((member) => member.status));
      const only = members[0].status;
      const status: GraphNodeStatus =
        statuses.size === 1 && (only === 'added' || only === 'removed') ? only : statuses.has('moved') ? 'moved' : [...statuses].some((s) => s !== 'context') ? 'changed' : 'context';
      const count = inside.get(key) ?? 0;
      return {
        id: groupId(key),
        label: view === 'calls' ? tail(key) : key ? `${tail(key)}/` : '(root)',
        detail: [dirname(key) ? `${dirname(key)}/` : '', `${members.length} ${noun[members.length === 1 ? 0 : 1]}`, count ? `${count} changed ${inner[count === 1 ? 0 : 1]} inside` : '']
          .filter(Boolean)
          .join(' · '),
        status,
      };
    });
  const folderEdges = [...joined.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.status.localeCompare(b.status));
  const where = view === 'modules' ? ['folder', 'folders'] : ['file', 'files'];
  if (groups.size > 1 && fits(folders, folderEdges)) return result('folders', folders, folderEdges, [`Grouped by ${where[0]}: ${shown.length} ${noun[1]} in ${groups.size} ${where[1]}.`]);
  // The list keeps within an export's limits: its first edges, in order, while their nodes fit.
  const listed = new Set<string>(drawnMoved.slice(0, caps.listNodes));
  const listEdges: GraphEdge[] = [];
  for (const edge of drawn) {
    if (listEdges.length >= caps.listEdges) break;
    const extra = [edge.from, edge.to].filter((id) => !listed.has(id));
    if (listed.size + new Set(extra).size > caps.listNodes) continue;
    for (const id of extra) listed.add(id);
    listEdges.push(edge);
  }
  const listNodes = shown.filter((n) => listed.has(n.id));
  const left = drawn.length - listEdges.length;
  return result('list', listNodes, listEdges, [
    `Too many changes to draw: ${shown.length} ${noun[1]} in ${groups.size} ${groups.size === 1 ? where[0] : where[1]}, as a list.`,
    ...(left ? [`${left} more ${left === 1 ? inner[0] : inner[1]} not listed: see the full graph.`] : []),
  ]);
}

/** A note on what the full view's cap left out: Changes shows it, the overview (its own, smaller view) does not. */
export const isCapNote = (note: string) => /^Showing \d+ (?:modules|functions) \(the cap is \d+\)/.test(note);

/** The PR's dependency and call-graph diff from its files' facts. */
export function buildDependencyGraph(input: GraphBuildInput): DependencyGraph {
  const caps = { ...GRAPH_CAPS, ...input.caps };
  const notes = [...(input.notes ?? [])];
  const goModules = input.goModules ?? [];
  const partial = new Set(input.partialPackages ?? []);
  const known = { base: sideFiles(input.files.base), head: sideFiles(input.files.head) };
  const base: SideFile[] = [];
  const head: SideFile[] = [];
  const renamed = new Map<string, string>();
  let unread = 0;
  const languages = new Set<GraphLanguage>();
  for (const file of input.changed) {
    const removed = removedStatus(file.status);
    const added = isNewStatus(file.status);
    const before = added ? undefined : file.before;
    const after = removed ? undefined : file.after;
    // A side that exists and was not read: the file counts on neither side.
    if ((!added && !before) || (!removed && !after)) {
      unread++;
      continue;
    }
    languages.add(file.language);
    const oldPath = isRenamed(file) ? (file.previousPath ?? file.path) : file.path;
    if (isRenamed(file) && file.previousPath) renamed.set(file.previousPath, file.path);
    if (before) base.push({ path: oldPath, canonical: removed ? oldPath : file.path, language: file.language, facts: own(before), changed: true });
    if (after) head.push({ path: file.path, canonical: file.path, language: file.language, facts: own(after), changed: true });
  }
  for (const neighbour of input.neighbours) {
    languages.add(neighbour.language);
    base.push({ ...neighbour, facts: own(neighbour.facts), canonical: neighbour.path, changed: false });
    head.push({ ...neighbour, facts: own(neighbour.facts), canonical: neighbour.path, changed: false });
  }
  if (unread) notes.push(`${unread} changed ${unread === 1 ? 'file was' : 'files were'} not read or did not parse on one side: ${unread === 1 ? 'its' : 'their'} imports and calls are left out.`);
  const parseErrors = [...base, ...head].filter((file) => file.changed && file.facts.errors).length;
  if (parseErrors) notes.push(`${parseErrors} changed file ${parseErrors === 1 ? 'side has' : 'sides have'} syntax errors: ${parseErrors === 1 ? 'its' : 'their'} edges are left out.`);
  if (partial.size) notes.push(`${partial.size} Go ${partial.size === 1 ? 'package has' : 'packages have'} more files than were read: ${partial.size === 1 ? 'its' : 'their'} imports are left out.`);
  const baseSide = buildSide(base, known.base, goModules, partial);
  const headSide = buildSide(head, known.head, goModules, partial);
  // A file seen on only one side because it errored on the other: compare its edges on neither.
  const erroredModules = new Set([...base, ...head].filter((file) => file.facts.errors).map((file) => moduleOf(file.canonical, file.language)));

  // ── Modules ──
  const moduleAlias = (id: string) => renamed.get(id) ?? id;
  const baseModules = remap(baseSide.modules, moduleAlias);
  for (const id of erroredModules) {
    baseModules.delete(id);
    headSide.modules.delete(id);
  }
  const cycles = newCycles(baseModules, headSide.modules, caps.cycles);
  const cycleEdges = new Set<string>();
  const cycleNodes = new Set<string>();
  for (const cycle of cycles)
    for (let i = 0; i < cycle.length - 1; i++) {
      cycleEdges.add(key(cycle[i], cycle[i + 1]));
      cycleNodes.add(cycle[i]);
    }
  const changedPaths = new Map(input.changed.map((file) => [file.path, file]));
  const removedPaths = new Map(input.changed.filter((file) => removedStatus(file.status)).map((file) => [file.path, file]));
  const moduleNodes = new Map<string, Omit<GraphNode, 'id'>>();
  const moduleNode = (id: string) => {
    if (moduleNodes.has(id)) return;
    const go = id.endsWith('/');
    const dir = go ? id.slice(0, -1).replace(/^\.$/, '') : dirname(id);
    const label = go ? dir || '(root)' : basename(id);
    let status: GraphNodeStatus = 'context';
    let movedFrom: string | undefined;
    if (go) {
      const inPackage = input.changed.filter((file) => file.language === 'go' && goPackageId(dirname(file.path)) === id);
      const baseHas = known.base.inDir(dir).some(isGoSource),
        headHas = known.head.inDir(dir).some(isGoSource);
      status = !baseHas && headHas ? 'added' : baseHas && !headHas ? 'removed' : inPackage.length ? 'changed' : 'context';
    } else {
      const file = changedPaths.get(id) ?? removedPaths.get(id);
      if (file) {
        status = isNewStatus(file.status) ? 'added' : removedStatus(file.status) ? 'removed' : isRenamed(file) ? 'moved' : 'changed';
        if (status === 'moved') movedFrom = file.previousPath;
      }
    }
    const link = status === 'removed' ? undefined : (headSide.moduleFiles.get(id) ?? (go ? undefined : id));
    moduleNodes.set(id, {
      label,
      ...(go ? {} : dir ? { detail: `${dir}/` } : {}),
      ...(link ? { path: link, line: 1 } : {}),
      status,
      ...(movedFrom ? { movedFrom } : {}),
      ...(cycleNodes.has(id) ? { cycle: true } : {}),
    });
  };
  const moduleEdges = diffEdges(baseModules, headSide.modules, cycleEdges);
  for (const edge of moduleEdges) {
    moduleNode(edge.from);
    moduleNode(edge.to);
  }
  const changedModules = [...new Set(input.changed.map((file) => moduleOf(file.path, file.language)))];
  const modules = capView(moduleNodes, moduleEdges, caps.modules, changedModules);
  const changedSources = new Set(changedModules);
  const importFiles = new Set(moduleEdges.filter((edge) => edge.status !== 'unchanged' && changedSources.has(edge.from)).map((edge) => edge.from)).size;

  // ── Calls ──
  const moves = input.moves ?? [];
  // A moved definition keeps its node: the base id is known by the head id. A moved type takes its methods along.
  const callAlias = new Map<string, string>();
  const ownerAlias = new Map<string, { to: string; move: GraphMove }>();
  const movedTo = new Map<string, GraphMove>();
  for (const move of moves) {
    const fromPaths = [move.from.path, renamed.get(move.from.path) ?? move.from.path];
    if (move.type) {
      for (const path of fromPaths) ownerAlias.set(callId(path, move.from.name), { to: callId(move.to.path, move.to.name), move });
      continue;
    }
    const to = callId(move.to.path, qualifiedOf(move.to.label));
    for (const path of fromPaths) callAlias.set(callId(path, qualifiedOf(move.from.label)), to);
    movedTo.set(to, move);
  }
  const aliasCall = (id: string) => {
    const direct = callAlias.get(id);
    if (direct) return direct;
    const method = /^(.*#[^#]*?)\.([^.#]+)$/.exec(id);
    const owner = method && ownerAlias.get(method[1]);
    return owner && method ? `${owner.to}.${method[2]}` : id;
  };
  const movedType = (id: string) => {
    for (const { to, move } of ownerAlias.values()) if (id.startsWith(`${to}.`)) return move;
    return undefined;
  };
  const baseCalls = remap(baseSide.calls, aliasCall);
  // Calls from a file with syntax errors on either side are compared on neither.
  const erroredFiles = new Set([...base, ...head].filter((file) => file.changed && file.facts.errors).map((file) => `${file.canonical}#`));
  for (const calls of [baseCalls, headSide.calls]) for (const from of [...calls.keys()]) if ([...erroredFiles].some((prefix) => from.startsWith(prefix))) calls.delete(from);
  const callEdges = diffEdges(baseCalls, headSide.calls, new Set());
  const callNodes = new Map<string, Omit<GraphNode, 'id'>>();
  const baseDefinitions = new Map([...baseSide.definitions].map(([id, d]) => [aliasCall(id), d]));
  const baseKnown = new Set([...baseSide.known.keys()].map(aliasCall));
  for (const edge of callEdges)
    for (const id of [edge.from, edge.to]) {
      if (callNodes.has(id)) continue;
      const now = headSide.definitions.get(id) ?? headSide.known.get(id);
      const was = baseDefinitions.get(id);
      const move = movedTo.get(id) ?? movedType(id);
      const where = now ?? was;
      if (!where) continue;
      // New or gone by whether the side's files define it at all, not by whether a call reached it there.
      const before = was ?? (baseKnown.has(id) ? where : undefined);
      const after = now;
      const status: GraphNodeStatus = move && now ? 'moved' : after && !before ? 'added' : before && !after ? 'removed' : 'context';
      callNodes.set(id, {
        label: where.label,
        detail: basename(where.canonical),
        ...(now ? { path: now.path, line: now.line } : {}),
        status,
        ...(status === 'moved' && move
          ? (renamed.get(move.from.path) ?? move.from.path) === move.to.path
            ? { movedFrom: move.type ? move.from.name : qualifiedOf(move.from.label), renamed: true as const }
            : { movedFrom: basename(move.from.path) }
          : {}),
      });
    }
  // With no call changed, the changed files' own definitions are where the view starts, as the changed files are for
  // the module view.
  const changedFiles = new Set(input.changed.map((file) => file.path));
  const calls = capView(
    callNodes,
    callEdges,
    caps.functions,
    [...callNodes.keys()].filter((id) => changedFiles.has(id.slice(0, id.indexOf('#'))))
  );
  const movedBetweenFiles = moves.filter((move) => (renamed.get(move.from.path) ?? move.from.path) !== move.to.path).length;
  for (const [view, cap, noun] of [
    [modules, caps.modules, 'modules'],
    [calls, caps.functions, 'functions'],
  ] as const)
    if (view.omitted.nodes)
      notes.push(
        `Showing ${view.nodes.length} ${noun} (the cap is ${cap}): the changed part and one hop of context. Left out: ${view.omitted.nodes} ${noun} and ${view.omitted.edges} ${view.omitted.edges === 1 ? 'edge' : 'edges'}.`
      );
  const ambiguousCalls = new Set([...[...baseSide.ambiguous].map(aliasCall), ...headSide.ambiguous]).size;
  const unresolvedCalls = new Set([...[...baseSide.unresolved].map(aliasCall), ...headSide.unresolved]).size;
  const labelOf = (id: string) => {
    const node = moduleNodes.get(id);
    return node ? (node.detail && !id.endsWith('/') ? `${node.detail}${node.label}` : node.label) : id;
  };
  const graph: DependencyGraph = {
    modules,
    calls,
    cycles: cycles.map((cycle) => cycle.map(labelOf)),
    stats: { importFiles, movedBetweenFiles, ambiguousCalls, unresolvedCalls },
    languages: [...languages].sort(),
    notes,
    overview: false,
    // From the whole graph, before the cap: a hub's importers are all counted, and every change is there.
    overviewViews: { modules: overviewView(moduleNodes, moduleEdges, 'modules', OVERVIEW_CAPS, cycles), calls: overviewView(callNodes, callEdges, 'calls') },
  };
  // The overview shows it outside test files only, and only with a change to show: a test-only change stays in Changes.
  const overviewImportFiles = new Set(
    moduleEdges.filter((edge) => edge.status !== 'unchanged' && changedSources.has(edge.from) && !isTestNode(edge.from) && !isTestNode(edge.to)).map((edge) => edge.from)
  ).size;
  const overviewMoves = moves.filter((move) => (renamed.get(move.from.path) ?? move.from.path) !== move.to.path && !isTestNode(move.to.path)).length;
  graph.overview = (overviewImportFiles >= 3 || overviewMoves > 0) && overviewDependencyDiagrams(graph).length > 0;
  return graph;
}

function diffEdges(base: ReadonlyMap<string, ReadonlySet<string>>, head: ReadonlyMap<string, ReadonlySet<string>>, cycles: ReadonlySet<string>): GraphEdge[] {
  const before = edgeKeys(base),
    after = edgeKeys(head);
  const out: GraphEdge[] = [];
  for (const id of new Set([...before, ...after])) {
    const [from, to] = id.split('\u0000');
    const status = before.has(id) && after.has(id) ? 'unchanged' : after.has(id) ? 'added' : 'removed';
    out.push({ from, to, status, ...(cycles.has(id) && status !== 'removed' ? { cycle: true } : {}) });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

// ── Drawing ─────────────────────────────────────────────────────────────────

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a view changed, in a sentence: "3 new imports, 1 removed." */
export function viewSummary(view: GraphView, noun: 'import' | 'call'): string {
  if (!view.added && !view.removed) return `No ${noun}s changed.`;
  const parts = [view.added ? plural(view.added, `new ${noun}`) : '', view.removed ? `${view.removed} removed` : ''].filter(Boolean);
  return `${parts.join(', ')}.`;
}

/**
 * The graph as Explanation diagrams (lib/explanation-diagrams.ts), built from the code: the module graph, and the
 * call graph when any call changed or a definition moved. The export draws these in both themes.
 */
export function dependencyDiagrams(
  graph: DependencyGraph,
  /** Also the call graph when no call changed (Changes' Dependencies view). */
  options: { allCalls?: boolean } = {}
): ExplanationDiagram[] {
  const out: ExplanationDiagram[] = [];
  const cycles = graph.cycles.length ? ` New import ${graph.cycles.length === 1 ? 'cycle' : 'cycles'}: ${graph.cycles.map((cycle) => cycle.join(' → ')).join('; ')}.` : '';
  const legend = ' Thick arrows are added, dotted ones removed.';
  if (graph.modules.edges.length) {
    const dependency: DependencyDiagramData = { view: 'modules', nodes: graph.modules.nodes, edges: graph.modules.edges, ...(graph.cycles.length ? { cycles: graph.cycles.length } : {}) };
    const { source, links } = dependencyMermaid(dependency);
    out.push({
      id: 'dependencies-modules',
      kind: 'architecture',
      title: 'Module dependencies, before and after',
      question: 'Which modules import which, and what this PR changes.',
      takeaway: `${viewSummary(graph.modules, 'import')}${cycles}${legend}`,
      mermaid: source,
      ...(links.length ? { links } : {}),
      status: 'ready',
      computed: true,
      dependency,
    });
  }
  const moved = graph.calls.nodes.some((node) => node.status === 'moved');
  if (graph.calls.edges.length && (graph.calls.added || graph.calls.removed || moved || options.allCalls)) {
    const dependency: DependencyDiagramData = { view: 'calls', nodes: graph.calls.nodes, edges: graph.calls.edges };
    const { source, links } = dependencyMermaid(dependency);
    const movedCount = graph.calls.nodes.filter((node) => node.status === 'moved').length;
    out.push({
      id: 'dependencies-calls',
      kind: 'architecture',
      title: 'Calls between definitions, before and after',
      question: 'Which definitions call which, and what this PR changes.',
      takeaway: `${viewSummary(graph.calls, 'call')}${movedCount ? ` ${plural(movedCount, 'moved definition')}.` : ''}${legend}`,
      mermaid: source,
      ...(links.length ? { links } : {}),
      status: 'ready',
      computed: true,
      dependency,
    });
  }
  return out;
}

/**
 * Whether an overview view shows a change: a drawn (or listed) new or removed edge, or a moved node, outside test files.
 * A change only to hubs' imports draws nothing, so it shows no card.
 */
export const overviewChanged = (view: OverviewView) =>
  // Grouped, a change can sit inside one folder, or be a move: what the folders stand for counts.
  view.shape === 'folders'
    ? view.nodes.some((node) => node.status !== 'context')
    : view.edges.some((edge) => edge.status !== 'unchanged' || !!edge.cycle) || view.nodes.some((node) => node.status === 'moved');

/**
 * The Explanation's overview of the graph, as diagrams (the app's overview card and an export alike): each view's
 * `overviewView`, the module view first, each only when it shows a change. A view too large to draw is its list.
 */
export function overviewDependencyDiagrams(graph: DependencyGraph): ExplanationDiagram[] {
  const out: ExplanationDiagram[] = [];
  const legend = ' Thick arrows are added, dotted ones removed.';
  for (const kind of ['modules', 'calls'] as const) {
    const overview = graph.overviewViews[kind];
    if (!overviewChanged(overview)) continue;
    const noun = kind === 'modules' ? 'import' : 'call';
    const added = overview.counted.edges.filter((edge) => edge.status === 'added').length;
    const removed = overview.counted.edges.filter((edge) => edge.status === 'removed').length;
    const movedCount = overview.counted.nodes.filter((node) => node.status === 'moved').length;
    const changes = [added ? plural(added, `new ${noun}`) : '', removed ? `${removed} removed` : ''].filter(Boolean).join(', ');
    // Only the cycles still whole without test files and hubs, named as the graph names them.
    const byId = new Map(overview.counted.nodes.map((node) => [node.id, node]));
    const name = (id: string) => {
      const node = byId.get(id);
      return node ? (node.detail && !id.endsWith('/') ? `${node.detail}${node.label}` : node.label) : id;
    };
    const kept = kind === 'modules' ? (overview.cycles ?? []) : [];
    const cycles = kept.length ? ` New import ${kept.length === 1 ? 'cycle' : 'cycles'}: ${kept.map((cycle) => cycle.map(name).join(' → ')).join('; ')}.` : '';
    const moved = kind === 'calls' && movedCount ? ` ${plural(movedCount, 'moved definition')}.` : '';
    const listOnly = overview.shape === 'list';
    const dependency: DependencyDiagramData = {
      view: kind,
      nodes: overview.nodes,
      edges: overview.edges,
      ...(kept.length ? { cycles: kept.length } : {}),
      summary: changeSummary({ view: kind, nodes: overview.counted.nodes, edges: overview.counted.edges, ...(kept.length ? { cycles: kept.length } : {}) }),
      ...(overview.notes.length ? { notes: overview.notes } : {}),
      ...(listOnly ? { listOnly: true as const } : {}),
    };
    // A list has no picture: an export carries its view, not a drawing.
    const { source, links } = listOnly ? { source: '', links: [] } : dependencyMermaid(dependency);
    out.push({
      id: `dependencies-${kind}`,
      kind: 'architecture',
      title: kind === 'modules' ? 'Module dependencies this PR changes' : 'Calls this PR changes',
      question: kind === 'modules' ? 'Which imports this PR adds and removes.' : 'Which calls between definitions this PR adds, removes or moves.',
      takeaway: `${changes ? `${changes}.` : ''}${moved}${cycles}${listOnly ? '' : legend}`.trim(),
      ...(source ? { mermaid: source } : {}),
      ...(links.length ? { links } : {}),
      status: 'ready',
      computed: true,
      dependency,
    });
  }
  return out;
}
