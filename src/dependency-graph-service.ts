import { Worker } from 'node:worker_threads';
import { syntaxLanguage } from '../lib/syntax-scope';
import { isGraphLanguage, type GraphLanguage } from '../lib/dependency-graph-facts';
import {
  dependencyGraphKey,
  dirname,
  emptyGraph,
  GRAPH_CAPS,
  goPackageId,
  importCandidates,
  resolveImport,
  sideFiles,
  type DependencyGraph,
  type DependencyGraphRequest,
  type GoModule,
  type GraphCaps,
  type GraphMove,
} from '../lib/dependency-graph';
import type { FactsItem, FactsSummary, GraphAnalyzer, GraphBuildRefs, MovesRef } from '../lib/dependency-graph-analyzer';
import type { TreeSitterFiles } from './conflict-checks';
import { mapLimit, type SchemaSources } from './schema-diff-service';

/**
 * The dependency graph's main-process service (lib/dependency-graph.ts). It only reads: the changed files at the base
 * and the head, the folders their imports point into, go.mod files, and one hop of unchanged neighbours, through the
 * same sources as the schema diff (src/schema-sources.ts: a local clone, the worktree, or GitHub). Every parse, the
 * moved-symbol match and the graph itself run in a worker (src/dependency-graph-worker.ts): nothing here walks a tree
 * or a graph, so the main process never blocks on it. One graph is kept per PR and base and head commit.
 */
export type GraphSources = Pick<SchemaSources, 'key' | 'list' | 'readBase' | 'readHead'>;

const READ_PARALLEL = 6;
/** Graphs kept, by PR and commits. */
const CACHED_GRAPHS = 16;
const removed = (status: string) => status === 'removed' || status === 'deleted';

export function createDependencyGraphService(deps: { analyzer: GraphAnalyzer; caps?: Partial<GraphCaps>; now?: () => number }) {
  const caps = { ...GRAPH_CAPS, ...deps.caps };
  const now = deps.now ?? (() => performance.now());
  const graphs = new Map<string, Promise<DependencyGraph>>();
  let computed = 0;

  async function compute(request: DependencyGraphRequest, sources: GraphSources): Promise<DependencyGraph> {
    computed++;
    // The worker keeps each text and its facts under these keys, apart from any other build in progress.
    const scope = `${computed}\u0000${dependencyGraphKey(request)}`;
    const keyOf = (which: 'before' | 'after' | 'neighbour', path: string) => `${scope}\u0000${which}\u0000${path}`;
    const started = now();
    const late = () => now() - started > caps.budgetMs;
    const notes: string[] = [];
    const all = request.files.flatMap((file) => {
      const language = syntaxLanguage(removed(file.status) ? file.path : file.path);
      return isGraphLanguage(language) ? [{ ...file, language }] : [];
    });
    const other = request.files.filter((file) => syntaxLanguage(file.path) === 'java' || syntaxLanguage(file.path) === 'csharp').length;
    if (other) notes.push(`${other} Java or C# ${other === 1 ? 'file is' : 'files are'} not read: the graph covers TypeScript, JavaScript, Python, Go and Rust.`);
    if (!all.length) return emptyGraph([...notes, 'No TypeScript, JavaScript, Python, Go or Rust files changed.']);
    const files = all.slice(0, caps.changedFiles);
    if (all.length > files.length) notes.push(`Read ${files.length} of ${all.length} changed files (the cap is ${caps.changedFiles}).`);

    const fit = (text: string | null) => (text !== null && text.length <= caps.fileCharacters ? text : null);
    const read = (side: 'base' | 'head', path: string) =>
      (side === 'base' ? sources.readBase(path) : sources.readHead(path)).then(fit, () => null);

    // ── The changed files, both sides ──
    const texts = await mapLimit(files, READ_PARALLEL, async (file) => {
      if (late()) return { before: null, after: null };
      const [before, after] = await Promise.all([
        file.status === 'added' ? Promise.resolve(undefined) : read('base', file.previousPath ?? file.path),
        removed(file.status) ? Promise.resolve(undefined) : read('head', file.path),
      ]);
      return { before, after };
    });
    const items: FactsItem[] = [];
    files.forEach((file, i) => {
      const { before, after } = texts[i];
      if (typeof before === 'string') items.push({ key: keyOf('before', file.path), language: file.language, text: before });
      if (typeof after === 'string') items.push({ key: keyOf('after', file.path), language: file.language, text: after });
    });
    const facts = await deps.analyzer.facts(items, Math.max(0, caps.budgetMs - (now() - started)));
    // Each side's imports, and the key its facts stay under in the worker: null when it was not read or did not parse.
    const changed = files.map((file, i) => {
      const { before, after } = texts[i];
      const side = (text: string | null | undefined, which: 'before' | 'after') => {
        if (text === undefined) return undefined;
        const summary: FactsSummary | null = text === null ? null : (facts[keyOf(which, file.path)] ?? null);
        return summary && { key: keyOf(which, file.path), imports: summary.imports };
      };
      return { ...file, before: side(before, 'before'), after: side(after, 'after') };
    });

    // ── go.mod: the nearest one above each changed Go file ──
    const goModules: GoModule[] = [];
    const goDirs = [...new Set(files.filter((file) => file.language === 'go').map((file) => dirname(file.path)))];
    const tried = new Map<string, Promise<GoModule | undefined>>();
    const goMod = (dir: string) => {
      let found = tried.get(dir);
      if (!found) {
        found = read('head', dir ? `${dir}/go.mod` : 'go.mod').then((text) => {
          const module = text && /^\s*module\s+("?)([^\s"]+)\1/m.exec(text)?.[2];
          return module ? { dir, module } : undefined;
        });
        tried.set(dir, found);
      }
      return found;
    };
    for (const start of goDirs) {
      for (let dir: string | undefined = start; dir !== undefined && tried.size < 16 && !late(); dir = dir ? dirname(dir) : undefined) {
        const module = await goMod(dir);
        if (module) {
          if (!goModules.some((known) => known.dir === module.dir)) goModules.push(module);
          break;
        }
      }
    }

    // ── The folders imports point into, listed at the base ──
    const folders = new Set<string>();
    for (const file of changed)
      for (const side of [file.before, file.after]) if (side) for (const path of importCandidates(file.path, file.language, side, goModules)) folders.add(dirname(path));
    for (const file of changed) if (file.previousPath) for (const path of importCandidates(file.previousPath, file.language, file.before ?? { imports: [] }, goModules)) folders.add(dirname(path));
    const listed = [...folders].slice(0, caps.folders);
    if (folders.size > listed.length) notes.push(`Listed ${listed.length} of ${folders.size} folders imports point into: imports into the rest are left out.`);
    const listings = await mapLimit(listed, READ_PARALLEL, (folder) => (late() ? Promise.resolve(undefined) : sources.list(folder).catch(() => undefined)));
    const baseFiles = new Set<string>();
    for (const listing of listings) for (const entry of listing ?? []) baseFiles.add(entry.path);
    for (const file of request.files) if (file.status !== 'added') baseFiles.add(file.previousPath ?? file.path);
    const headFiles = new Set(baseFiles);
    for (const file of request.files) {
      if (file.previousPath) headFiles.delete(file.previousPath);
      if (removed(file.status)) headFiles.delete(file.path);
      else headFiles.add(file.path);
    }

    // ── One hop of unchanged neighbours: imported files, and Go packages' other files ──
    const changedPaths = new Set(request.files.flatMap((file) => [file.path, ...(file.previousPath ? [file.previousPath] : [])]));
    const known = { base: sideFiles(baseFiles), head: sideFiles(headFiles) };
    const wanted = new Map<string, GraphLanguage>();
    const partialPackages: string[] = [];
    const goPackage = (dir: string, language: GraphLanguage, own: boolean) => {
      const inPackage = known.head.inDir(dir).filter((path) => path.endsWith('.go') && !path.endsWith('_test.go') && !changedPaths.has(path));
      const unchangedBase = known.base.inDir(dir).filter((path) => path.endsWith('.go') && !path.endsWith('_test.go') && !changedPaths.has(path));
      const paths = [...new Set([...inPackage, ...unchangedBase])].sort();
      if (paths.length > caps.packageFiles) partialPackages.push(goPackageId(dir));
      for (const path of paths.slice(0, caps.packageFiles)) if (own || wanted.size < caps.neighbours) wanted.set(path, language);
    };
    for (const dir of new Set(changed.filter((file) => file.language === 'go').flatMap((file) => [dirname(file.path), ...(file.previousPath ? [dirname(file.previousPath)] : [])]))) goPackage(dir, 'go', true);
    const ownPackages = wanted.size;
    for (const file of changed)
      for (const [which, side] of [
        ['base', file.before],
        ['head', file.after],
      ] as const) {
        if (!side) continue;
        const from = which === 'base' ? (file.previousPath ?? file.path) : file.path;
        for (const fact of side.imports)
          for (const target of resolveImport(from, file.language, fact, known[which], goModules)) {
            if (wanted.size - ownPackages >= caps.neighbours) break;
            if (target.module.endsWith('/')) goPackage(target.module === './' ? '' : target.module.slice(0, -1), file.language, false);
            else if (!changedPaths.has(target.module) && !wanted.has(target.module)) wanted.set(target.module, file.language);
          }
      }
    const neighbourList = [...wanted];
    const neighbourTexts = await mapLimit(neighbourList, READ_PARALLEL, ([path]) => (late() ? Promise.resolve(null) : read('base', path)));
    if (neighbourTexts.some((text) => text === null)) {
      const missing = neighbourTexts.filter((text) => text === null).length;
      notes.push(`${missing} imported ${missing === 1 ? 'file was' : 'files were'} not read: calls into ${missing === 1 ? 'it' : 'them'} are left out.`);
    }
    const neighbourItems: FactsItem[] = neighbourList.flatMap(([path, language], i) => {
      const text = neighbourTexts[i];
      return text ? [{ key: keyOf('neighbour', path), language, text }] : [];
    });
    const neighbourFacts = await deps.analyzer.facts(neighbourItems, Math.max(0, caps.budgetMs - (now() - started)));
    // A Go package with an unread file is not complete: its imports are not compared.
    neighbourList.forEach(([path, language], i) => {
      if (language === 'go' && (!neighbourTexts[i] || !neighbourFacts[keyOf('neighbour', path)]) && !partialPackages.includes(goPackageId(dirname(path)))) partialPackages.push(goPackageId(dirname(path)));
    });
    const neighbours = neighbourList.flatMap(([path, language]) => (neighbourFacts[keyOf('neighbour', path)] ? [{ path, language, key: keyOf('neighbour', path) }] : []));

    // ── Moved definitions, then the graph, in the worker ──
    const moveItems: MovesRef[] = files.flatMap((file, i) => {
      const { before, after } = texts[i];
      if (before === null || after === null) return [];
      return [
        {
          path: file.path,
          ...(file.previousPath ? { previousPath: file.previousPath } : {}),
          status: file.status,
          language: file.language,
          ...(typeof before === 'string' ? { before: keyOf('before', file.path) } : {}),
          ...(typeof after === 'string' ? { after: keyOf('after', file.path) } : {}),
        },
      ];
    });
    const moves: GraphMove[] = late() ? [] : await deps.analyzer.moves(moveItems).catch(() => []);
    if (late()) notes.push(`Reading stopped after ${Math.round(caps.budgetMs / 1000)} seconds: what was read is shown.`);
    const input: GraphBuildRefs = {
      changed: changed.map((file) => ({
        path: file.path,
        ...(file.previousPath ? { previousPath: file.previousPath } : {}),
        status: file.status,
        language: file.language,
        before: file.before === undefined ? undefined : (file.before?.key ?? null),
        after: file.after === undefined ? undefined : (file.after?.key ?? null),
      })),
      neighbours,
      files: { base: [...baseFiles], head: [...headFiles] },
      goModules,
      moves,
      partialPackages,
      notes,
      caps,
    };
    return deps.analyzer.build(input);
  }

  return {
    /** The PR's graph, read once per PR and base and head commit; a failed read is tried again next time. */
    graph(request: DependencyGraphRequest, sources: GraphSources): Promise<DependencyGraph> {
      const key = dependencyGraphKey(request);
      const known = graphs.get(key);
      if (known) {
        graphs.delete(key);
        graphs.set(key, known);
        return known;
      }
      const work = compute(request, sources);
      graphs.set(key, work);
      while (graphs.size > CACHED_GRAPHS) graphs.delete(graphs.keys().next().value as string);
      work.catch(() => {
        if (graphs.get(key) === work) graphs.delete(key);
      });
      return work;
    },
    /** Graphs built so far, for the tests. */
    computed: () => computed,
  };
}

// ── The worker client ───────────────────────────────────────────────────────────────────────────────────────────────

export type GraphWorkerRequest =
  | { id: number; type: 'facts'; items: FactsItem[]; budgetMs: number }
  | { id: number; type: 'moves'; files: MovesRef[] }
  | { id: number; type: 'build'; input: GraphBuildRefs };
export type GraphWorkerResponse = { id: number; result: unknown } | { id: number; error: string };

/**
 * The graph's worker (src/dependency-graph-worker.ts): tree-sitter parses, the move match and the graph run off the
 * main thread. A request that times out or a worker that fails rejects; the worker stops after a quiet minute.
 */
export function createDependencyGraphWorker(script: string, files: () => TreeSitterFiles, timeoutMs = 60_000, idleMs = 60_000): GraphAnalyzer & { dispose(): Promise<void> } {
  let worker: Worker | undefined;
  let serial = 0;
  let disposed = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const waiting = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  const terminate = async () => {
    const previous = worker;
    worker = undefined;
    previous?.removeAllListeners();
    await previous?.terminate().catch(() => {});
  };
  const fail = (error: Error) => {
    for (const job of waiting.values()) job.reject(error);
    waiting.clear();
    return terminate();
  };
  const scheduleIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (!waiting.size) void terminate();
    }, idleMs);
    idle.unref();
  };
  const start = () => {
    if (worker) return worker;
    const started = new Worker(script, { workerData: files() });
    started.on('message', (message: GraphWorkerResponse) => {
      const job = waiting.get(message.id);
      waiting.delete(message.id);
      if ('error' in message) job?.reject(new Error(message.error));
      else job?.resolve(message.result);
    });
    started.on('error', (error) => {
      console.warn('[dependencies] The graph worker failed.', error);
      if (worker === started) void fail(error instanceof Error ? error : new Error(String(error)));
    });
    started.on('exit', () => {
      if (worker === started) void fail(new Error('The graph worker stopped.'));
    });
    started.unref();
    worker = started;
    return started;
  };
  type Body = GraphWorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
  const call = <T>(body: Body) =>
    new Promise<T>((resolve, reject) => {
      if (disposed) {
        reject(new Error('Gnosis is quitting.'));
        return;
      }
      clearTimeout(idle);
      const id = ++serial;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error('Building the dependency graph took too long.'));
        scheduleIdle();
      }, timeoutMs);
      waiting.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result as T);
          scheduleIdle();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
          scheduleIdle();
        },
      });
      try {
        start().postMessage({ id, ...body });
      } catch (error) {
        waiting.delete(id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
        scheduleIdle();
      }
    });
  return {
    facts: (items, budgetMs) => call({ type: 'facts', items, budgetMs }),
    moves: (files) => call({ type: 'moves', files }),
    build: (input) => call({ type: 'build', input }),
    dispose: () => {
      disposed = true;
      clearTimeout(idle);
      return fail(new Error('Gnosis is quitting.'));
    },
  };
}
