import { useEffect, useState } from 'react';
import { dependencyGraphKey, overviewDependencyDiagrams, GRAPH_CAPS, type DependencyGraph, type DependencyGraphRequest } from './dependency-graph';
import { isGraphLanguage } from './dependency-graph-facts';
import { syntaxLanguage } from './syntax-scope';
import type { ExplanationDiagram } from './explanation-diagrams';
import type { ReviewGuide } from './types';
import type { InspectionRevision, PrChanges } from './pr-changes';
import { isWorktreeUrl } from './local-url';

/**
 * The dependency graphs the renderer has read (src/dependency-graph-service.ts builds them), shared by Changes'
 * Dependencies view, the Explanation's overview and an export, so all three show one read: each asks at the PR's
 * comparison base (the merge base Changes diffs against) and head. Keyed by PR and those commits, which are
 * immutable. A worktree's graph, whose head is the working tree, and a graph cut short are never kept.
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
      if (graph.partial || isWorktreeUrl(request.url)) return graph;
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
    if (!request) return;
    // A kept graph goes into state too: evicted from the cache later, the view still has it.
    const saved = cached.get(key);
    if (saved) {
      setState({ key, value: { status: 'ready', graph: saved } });
      return;
    }
    let cancelled = false;
    // A retry shows its read in progress.
    setState({ key, value: { status: 'loading' } });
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

/** A PR's changes as a graph request: its comparison base (the merge base), its head and its files, as Changes has them. */
export function snapshotGraphRequest(snapshot: PrChanges): DependencyGraphRequest {
  return {
    url: snapshot.url,
    ...(snapshot.metadata.baseRepo ? { baseRepo: snapshot.metadata.baseRepo } : {}),
    ...(snapshot.metadata.headRepo ? { headRepo: snapshot.metadata.headRepo } : {}),
    baseSha: snapshot.comparisonBase,
    headSha: snapshot.metadata.headSha,
    files: snapshot.files.map((file) => ({ path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}), status: file.status })),
  };
}

/** The revision an explanation was written at, or undefined for a stack (each member has its own) or a worktree. */
export function reviewRevision(review: ReviewGuide | undefined): InspectionRevision | undefined {
  if (!review?.baseSha || !review.headSha || isWorktreeUrl(review.prUrl)) return undefined;
  if ((review.snapshot?.subject.members.length ?? 0) > 1) return undefined;
  return { url: review.prUrl, baseSha: review.baseSha, headSha: review.headSha };
}

/**
 * An explanation's PR as a graph request, from the same file list Changes reads (lib/inspection-cache.ts): at its
 * comparison base, never the base branch's tip, so the base branch's own later changes are not counted as the PR's.
 * Undefined when there is no revision to read or the list read is for another head.
 */
export async function reviewGraphRequest(
  review: ReviewGuide | undefined,
  readChanges: (revision: InspectionRevision) => Promise<PrChanges> = (revision) =>
    import('./inspection-cache').then(({ inspectionData }) => inspectionData.readChanges(revision, false, true))
): Promise<DependencyGraphRequest | undefined> {
  const revision = reviewRevision(review);
  if (!revision) return undefined;
  const snapshot = await readChanges(revision).catch(() => undefined);
  return snapshot && snapshot.metadata.headSha === revision.headSha && !snapshot.comparison && !snapshot.stackComparison ? snapshotGraphRequest(snapshot) : undefined;
}

/**
 * Whether a PR could show its graph in the Explanation's overview: imports changed in 3 or more files, or a definition
 * moved between files, need at least two changed files the graph reads. With fewer, nothing is read for the overview.
 */
export const overviewPossible = (request: Pick<DependencyGraphRequest, 'files'>) =>
  request.files.filter((file) => isGraphLanguage(syntaxLanguage(file.path))).length >= 2;

/**
 * The graph of an explanation's PR, read once `enabled`, in the background (`automatic`); undefined while there is
 * nothing to read, and for a PR whose graph could not show in the overview.
 */
export function useReviewDependencyGraph(review: ReviewGuide | undefined, enabled: boolean): DependencyGraphState | undefined {
  const revision = enabled ? reviewRevision(review) : undefined;
  const revisionKey = revision ? `${revision.url}\u0000${revision.baseSha}\u0000${revision.headSha}` : '';
  // Known at once on a later open, so a kept graph is ready at the first render.
  const [request, setRequest] = useState<{ key: string; value?: DependencyGraphRequest } | undefined>(() =>
    resolved.has(revisionKey) ? { key: revisionKey, value: resolved.get(revisionKey) } : undefined
  );
  useEffect(() => {
    if (!revisionKey) return;
    if (resolved.has(revisionKey)) {
      setRequest({ key: revisionKey, value: resolved.get(revisionKey) });
      return;
    }
    let cancelled = false;
    void reviewGraphRequest(review).then((found) => {
      const value = found && overviewPossible(found) ? { ...found, automatic: true } : undefined;
      if (value) resolved.set(revisionKey, value);
      if (!cancelled) setRequest({ key: revisionKey, value });
    });
    return () => {
      cancelled = true;
    };
    // The revision key stands for the review's revision.
  }, [revisionKey]);
  const known = request?.key === revisionKey ? request.value : resolved.get(revisionKey);
  return useDependencyGraph(known);
}
/** Explanations' requests already read, by revision: the comparison base of a revision never changes. */
const resolved = new Map<string, DependencyGraphRequest>();

/** How long an export waits for a graph it has not read yet: longer than the graph's own reading budget. */
export const EXPORT_GRAPH_BUDGET_MS = GRAPH_CAPS.budgetMs + 5_000;

/**
 * The overview's dependency diagrams for an export (lib/explanation-snapshot-build.ts), as the tab shows them: none
 * when the graph would not show in the overview, or when it cannot be read within the budget.
 */
export async function exportDependencyDiagrams(review: ReviewGuide, budgetMs = EXPORT_GRAPH_BUDGET_MS): Promise<ExplanationDiagram[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), budgetMs);
  });
  try {
    const read = reviewGraphRequest(review).then((request) => (request ? loadDependencyGraph(request) : undefined)).catch(() => undefined);
    const graph = await Promise.race([read, late]);
    return graph?.overview ? overviewDependencyDiagrams(graph) : [];
  } finally {
    clearTimeout(timer);
  }
}
