import { useEffect, useMemo, useState } from 'react';
import { Button } from './ui/button';
import { DiagramCard } from './ExplanationDiagrams';
import { LoadingIndicator } from './LoadingState';
import { dependencyDiagrams, type DependencyGraph, type DependencyGraphRequest } from '../lib/dependency-graph';
import { useDependencyGraph } from '../lib/dependency-graph-cache';
import type { DiagramLink } from '../lib/explanation-diagrams';

/**
 * The PR's dependency and call-graph diff (lib/dependency-graph.ts), built from the code: the module graph, and the
 * call graph a switch away, through the Explanation's own diagram card (components/ExplanationDiagrams.tsx), with a
 * legend and what the graph left out. The Explanation's overview shows it when imports changed in 3 or more files or a
 * definition moved between files; Changes shows it for any PR in its Dependencies view.
 */
export function DependencyGraphCard({
  graph,
  allCalls = false,
  canShowCode,
  onShowCode,
  onOpenInChanges,
}: {
  graph: DependencyGraph;
  /** Offer the call graph even when no call changed. */
  allCalls?: boolean;
  canShowCode?: (link: DiagramLink) => boolean;
  onShowCode?: (link: DiagramLink) => void;
  onOpenInChanges?: (link: DiagramLink) => void;
}) {
  const diagrams = useMemo(() => dependencyDiagrams(graph, { allCalls }), [graph, allCalls]);
  const [choice, setChoice] = useState<'modules' | 'calls'>(() => (diagrams[0]?.id === 'dependencies-calls' ? 'calls' : 'modules'));
  const diagram = diagrams.find((d) => d.id === `dependencies-${choice}`) ?? diagrams[0];
  if (!diagram) return null;
  const dropped = graph.stats.ambiguousCalls + graph.stats.unresolvedCalls;
  return (
    <div className="dependency-graph">
      <DiagramCard diagram={diagram} canShowCode={canShowCode} onShowCode={onShowCode} onOpenInChanges={onOpenInChanges}>
        <div className="dependency-graph-bar">
          {diagrams.length > 1 && (
            <div className="markdown-view-switch dependency-graph-switch" role="group" aria-label="Graph">
              {diagrams.map((d) => {
                const id = d.id === 'dependencies-calls' ? 'calls' : 'modules';
                return (
                  <Button key={d.id} variant={diagram.id === d.id ? 'secondary' : 'ghost'} size="sm" aria-pressed={diagram.id === d.id} onClick={() => setChoice(id)}>
                    {id === 'calls' ? 'Calls' : 'Modules'}
                  </Button>
                );
              })}
            </div>
          )}
          <DependencyLegend />
        </div>
        {(graph.notes.length > 0 || (diagram.id === 'dependencies-calls' && dropped > 0)) && (
          <ul className="dependency-graph-notes">
            {graph.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
            {diagram.id === 'dependencies-calls' && dropped > 0 && (
              <li>
                {dropped} {dropped === 1 ? 'call is' : 'calls are'} left out: the name matched more than one definition, or none in the repository.
              </li>
            )}
          </ul>
        )}
      </DiagramCard>
    </div>
  );
}

/**
 * Whether the Explanation may show a card that became ready after it opened, without moving what the reader is
 * reading (the reading position, #740, relies on stable heights): ready at the first render, or later while the
 * document is still at its top. Otherwise it waits for the next open, when the graph is cached and ready at once.
 */
export function useInsertWithoutShift(
  ready: boolean,
  /** The element the Explanation scrolls in. */
  scroller: () => Element | null,
  /** The review and revision: another one decides afresh. */
  resetKey: string
): boolean {
  const [state, setState] = useState({ key: resetKey, allowed: ready });
  let current = state;
  if (state.key !== resetKey) {
    current = { key: resetKey, allowed: ready };
    setState(current);
  }
  useEffect(() => {
    if (!ready || current.allowed) return;
    const element = scroller();
    if (!element || element.scrollTop <= 1) setState({ key: resetKey, allowed: true });
  }, [ready, current.allowed, resetKey]);
  return ready && current.allowed;
}

/** What the marks mean: each one is a line style or a label, never a colour alone. */
function DependencyLegend() {
  return (
    <ul className="dependency-legend" aria-label="Legend">
      <li>
        <svg aria-hidden="true" width="28" height="8" viewBox="0 0 28 8">
          <line x1="1" y1="4" x2="27" y2="4" strokeWidth="3" />
        </svg>
        New
      </li>
      <li>
        <svg aria-hidden="true" width="28" height="8" viewBox="0 0 28 8">
          <line x1="1" y1="4" x2="27" y2="4" strokeWidth="1.5" strokeDasharray="3 3" />
        </svg>
        Removed
      </li>
      <li>
        <svg aria-hidden="true" width="28" height="8" viewBox="0 0 28 8">
          <line x1="1" y1="4" x2="27" y2="4" strokeWidth="1.5" />
        </svg>
        Unchanged
      </li>
      <li>
        <span className="dependency-legend-chip">new</span>
        <span className="dependency-legend-chip" data-kind="changed">
          changed
        </span>
        Added or changed, with “moved from” under a moved one
      </li>
    </ul>
  );
}

/**
 * Changes' Dependencies view: the whole PR's graph, read on demand, with its loading, failure and empty states. A node
 * of a changed file opens it in Changes.
 */
export function DependencyGraphPanel({
  request,
  canShowCode,
  onShowCode,
}: {
  request: DependencyGraphRequest;
  canShowCode?: (link: DiagramLink) => boolean;
  onShowCode?: (link: DiagramLink) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const state = useDependencyGraph(request, attempt);
  if (!state || state.status === 'loading')
    return (
      <div className="dependency-graph-status" role="status">
        <LoadingIndicator>Reading imports and calls…</LoadingIndicator>
      </div>
    );
  if (state.status === 'error')
    return (
      <div className="dependency-graph-status" role="alert">
        <p>The dependency graph could not be built: {state.message}</p>
        <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
          Retry
        </Button>
      </div>
    );
  const { graph } = state;
  if (!graph.modules.edges.length && !graph.calls.edges.length)
    return (
      <div className="dependency-graph-status" role="status">
        <p>No imports or calls between definitions were found in the changed files.</p>
        {graph.notes.length > 0 && (
          <ul className="dependency-graph-notes">
            {graph.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </div>
    );
  return <DependencyGraphCard graph={graph} allCalls canShowCode={canShowCode} onShowCode={onShowCode} />;
}
