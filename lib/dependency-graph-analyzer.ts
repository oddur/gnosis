import { structuredPatch } from 'diff';
import type { createSyntaxEngine } from './syntax-scope';
import { languageFamily, matchMoves, MOVE_GROUPS, type MoveFile } from './moved-symbols';
import type { FileFacts, GraphLanguage } from './dependency-graph-facts';
import { buildDependencyGraph, isNewStatus, type ChangedFileFacts, type DependencyGraph, type GraphBuildInput, type GraphMove } from './dependency-graph';
import { textHash } from './text-hash';

/**
 * The dependency graph's parsing (lib/dependency-graph.ts), given a tree-sitter engine: each text's facts, cached by its
 * contents, the PR's moved definitions through the moved-symbol matcher (lib/moved-symbols.ts), and the graph. The
 * worker (src/dependency-graph-worker.ts) runs it in the app; the unit tests run it in process with the same parser.
 *
 * The texts and their full facts stay here, by the keys the caller gave them: the caller gets only each file's imports
 * (what it needs to list folders and pick neighbours), and names the rest by key when it asks for moves and the graph.
 * So the main process never receives, or sends back, a PR's definitions and calls.
 */
type Engine = Pick<ReturnType<typeof createSyntaxEngine>, 'graphFacts' | 'symbols'>;

export interface FactsItem {
  key: string;
  language: GraphLanguage;
  text: string;
}
/** What the caller gets back for a text: its imports, and whether it had syntax errors. */
export type FactsSummary = Pick<FileFacts, 'imports' | 'errors'>;
/** A changed file for the move match, its sides named by the keys their texts were read under. */
export interface MovesRef {
  path: string;
  previousPath?: string;
  status: string;
  language: GraphLanguage;
  before?: string;
  after?: string;
  /** Not read or not parsed: its family matches nothing, since it could hold a rival. */
  unread?: true;
}
/** The graph's input with each file's facts named by key. A side that is null was not read. */
export type GraphBuildRefs = Omit<GraphBuildInput, 'changed' | 'neighbours'> & {
  changed: (Omit<ChangedFileFacts, 'before' | 'after'> & { before?: string | null; after?: string | null })[];
  neighbours: { path: string; language: GraphLanguage; key: string }[];
};

/** What the service asks of a parser: the app's worker, or this module in process. */
export interface GraphAnalyzer {
  /** Each text's imports, or null when it did not parse. Items past the budget come back missing. */
  facts(items: FactsItem[], budgetMs: number): Promise<Record<string, FactsSummary | null>>;
  /** Definitions moved between files or renamed, with every changed file of a language read. */
  moves(files: MovesRef[]): Promise<GraphMove[]>;
  /** The graph; the keys it names are let go. */
  build(input: GraphBuildRefs): Promise<DependencyGraph>;
  /** Keeps the parser's state (texts and facts by key) from facts() to build(); returns its release. */
  hold?(): () => void;
}

/** Parsed texts kept by content, and the texts and facts of builds in progress by key. */
const CACHE_FILES = 2000;
const KEPT_KEYS = 6000;

/** Patch hunks of two texts, as GitHub sends them: three lines of context. */
function hunks(before: string, after: string) {
  return structuredPatch('a', 'b', before, after, '', '', { context: 3 }).hunks.map((hunk) => ({
    oldStart: hunk.oldStart,
    newStart: hunk.newStart,
    rows: hunk.lines.filter((line) => !line.startsWith('\\')).map((line) => ({ type: line[0] as ' ' | '+' | '-', text: line.slice(1) })),
  }));
}

export function createGraphAnalyzer(engine: Engine, now: () => number = () => performance.now()): GraphAnalyzer {
  const cache = new Map<string, FileFacts | null>();
  const byKey = new Map<string, { text: string; facts: FileFacts | null }>();
  const keep = (key: string, value: { text: string; facts: FileFacts | null }) => {
    byKey.delete(key);
    byKey.set(key, value);
    while (byKey.size > KEPT_KEYS) byKey.delete(byKey.keys().next().value as string);
  };
  return {
    async facts(items, budgetMs) {
      const started = now();
      const out: Record<string, FactsSummary | null> = {};
      for (const item of items) {
        const id = `${item.language}\u0000${item.text.length}\u0000${textHash(item.text)}`;
        let facts = cache.get(id);
        if (facts === undefined) {
          if (now() - started > budgetMs) continue;
          try {
            facts = await engine.graphFacts(item.language, item.text);
          } catch {
            facts = null;
          }
          cache.set(id, facts);
          if (cache.size > CACHE_FILES) cache.delete(cache.keys().next().value as string);
        }
        // A text that did not parse is never asked for again: its key is not kept.
        if (facts) keep(item.key, { text: item.text, facts });
        else byKey.delete(item.key);
        out[item.key] = facts && { imports: facts.imports, ...(facts.errors ? { errors: true } : {}) };
      }
      return out;
    },
    async moves(files) {
      const read: MoveFile[] = [];
      const failed = new Set<string>();
      for (const file of files) {
        const family = languageFamily(file.language);
        try {
          if (file.unread) throw Error('Not read');
          const before = file.before === undefined ? undefined : byKey.get(file.before)?.text;
          const after = file.after === undefined ? undefined : byKey.get(file.after)?.text;
          const removed = file.status === 'removed' || file.status === 'deleted';
          const input =
            isNewStatus(file.status) && after !== undefined
              ? ({ mode: 'added', text: after } as const)
              : removed && before !== undefined
                ? ({ mode: 'deleted', text: before } as const)
                : before !== undefined && after !== undefined
                  ? ({ mode: 'modified', text: after, hunks: hunks(before, after) } as const)
                  : undefined;
          if (!input) throw Error('A side is missing');
          const { prints } = await engine.symbols(file.language, input);
          read.push({ file: file.path, url: '', headSha: '', path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}), family, prints });
        } catch {
          // A file of the family went unread: it could hold a rival, so the family matches nothing.
          failed.add(family);
        }
      }
      const matched = matchMoves(read.filter((file) => !failed.has(file.family)));
      return matched.moves
        .filter((move) => move.from.path !== move.to.path || move.from.name !== move.to.name)
        .map((move) => ({
          from: { path: move.from.path, label: move.from.label, name: move.from.name },
          to: { path: move.to.path, label: move.to.label, name: move.to.name },
          ...(MOVE_GROUPS[move.from.kind] === 'type' ? { type: true } : {}),
        }));
    },
    build(input) {
      // Every key the build names is let go after it, whether it builds or fails.
      const used = new Set<string>(
        [...input.changed.flatMap((file) => [file.before, file.after]), ...input.neighbours.map((file) => file.key)].filter((key): key is string => typeof key === 'string')
      );
      const facts = (key: string | null | undefined) => {
        if (key === undefined) return undefined;
        if (key === null) return null;
        const kept = byKey.get(key);
        // A key this parser never read (it restarted since): fail, never a graph missing the file.
        if (!kept) throw Error('The dependency graph lost its parsed files. Open it again to read them.');
        return kept.facts;
      };
      try {
        return Promise.resolve(
          buildDependencyGraph({
            ...input,
            changed: input.changed.map((file) => ({ ...file, before: facts(file.before), after: facts(file.after) })),
            neighbours: input.neighbours.flatMap((file) => {
              const found = facts(file.key);
              return found ? [{ path: file.path, language: file.language, facts: found }] : [];
            }),
          })
        );
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      } finally {
        for (const key of used) byKey.delete(key);
      }
    },
  };
}
