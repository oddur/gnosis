import { useEffect, useState } from 'react';
import { dependencyDiagrams, dependencyGraphKey, type DependencyGraph, type DependencyGraphRequest } from './dependency-graph';
import type { ExplanationDiagram } from './explanation-diagrams';
import type { ReviewGuide } from './types';

/**
 * The dependency graphs the renderer has read (src/dependency-graph-service.ts builds them), shared by Changes'
 * Dependencies view, the Explanation's overview and an export, so all three show one read. Keyed by PR and base and
 * head commit: the commits are immutable, so a graph never goes stale.
 */
const cached = new Map<string, DependencyGraph>();
const pending = new Map<string, Promise<DependencyGraph>>();
const LIMIT = 16;

export function loadDependencyGraph(request: DependencyGraphRequest): Promise<DependencyGraph> {
  const key = dependencyGraphKey(request);
  const value = cached.get(key);
  if (value) return Promise.resolve(value);
  const existing = pending.get(key);
  if (existing) return existing;
  // A page without the main process's API (a fixture, the export reader) reads nothing: a failed read, never a throw.
  const read = (() => {
    try {
      return window.electronAPI.dependencyGraph(request);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  })();
  const work = read
    .then((graph) => {
      cached.set(key, graph);
      while (cached.size > LIMIT) cached.delete(cached.keys().next().value as string);
      return graph;
    })
    .finally(() => {
      if (pending.get(key) === work) pending.delete(key);
    });
  pending.set(key, work);
  return work;
}

export type DependencyGraphState = { status: 'loading' } | { status: 'ready'; graph: DependencyGraph } | { status: 'error'; message: string };

/** The graph for a request; an unset request loads nothing. `attempt` retries after an error. */
export function useDependencyGraph(request: DependencyGraphRequest | undefined, attempt = 0): DependencyGraphState | undefined {
  const key = request ? dependencyGraphKey(request) : '';
  const [state, setState] = useState<{ key: string; value: DependencyGraphState }>();
  useEffect(() => {
    if (!request || cached.has(key)) return;
    let cancelled = false;
    loadDependencyGraph(request).then(
      (graph) => !cancelled && setState({ key, value: { status: 'ready', graph } }),
      (error: unknown) =>
        !cancelled &&
        setState({
          key,
          value: { status: 'error', message: (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') },
        })
    );
    return () => {
      cancelled = true;
    };
    // The key stands for the request.
  }, [key, attempt]);
  if (!request) return undefined;
  const saved = cached.get(key);
  if (saved) return { status: 'ready', graph: saved };
  return state?.key === key ? state.value : { status: 'loading' };
}

/**
 * An explanation's PR as a graph request: its commits and changed files. Undefined for a stack (each member has its own
 * commits) and for an explanation saved without its commits or file list.
 */
export function reviewGraphRequest(review: ReviewGuide | undefined): DependencyGraphRequest | undefined {
  if (!review?.baseSha || !review.headSha || !review.changedFiles?.length) return undefined;
  if ((review.snapshot?.subject.members.length ?? 0) > 1) return undefined;
  return {
    url: review.prUrl,
    ...(review.baseRepo ? { baseRepo: review.baseRepo } : {}),
    ...(review.headRepo ? { headRepo: review.headRepo } : {}),
    baseSha: review.baseSha,
    headSha: review.headSha,
    files: review.changedFiles.map((file) => ({ path: file.filename, ...(file.previousFilename ? { previousPath: file.previousFilename } : {}), status: file.status })),
  };
}

/** How long an export waits for a graph it has not read yet. */
export const EXPORT_GRAPH_BUDGET_MS = 15_000;

/**
 * The overview's dependency diagrams for an export (lib/explanation-snapshot-build.ts), as the tab shows them: none
 * when the graph would not show in the overview, or when it cannot be read within the budget.
 */
export async function exportDependencyDiagrams(review: ReviewGuide, budgetMs = EXPORT_GRAPH_BUDGET_MS): Promise<ExplanationDiagram[]> {
  const request = reviewGraphRequest(review);
  if (!request) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), budgetMs);
  });
  try {
    const graph = await Promise.race([loadDependencyGraph(request).catch(() => undefined), late]);
    return graph?.overview ? dependencyDiagrams(graph) : [];
  } finally {
    clearTimeout(timer);
  }
}
