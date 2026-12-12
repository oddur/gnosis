import { useEffect, useMemo, useState } from 'react';
import { Button } from './ui/button';
import { DiagramCard } from './ExplanationDiagrams';
import { LoadingIndicator } from './LoadingState';
import { Network } from 'lucide-react';
import { dependencyDiagrams, isCapNote, isTestNode, overviewDependencyDiagrams, withoutTests, type DependencyGraph, type DependencyGraphRequest } from '../lib/dependency-graph';
import { useDependencyGraph } from '../lib/dependency-graph-cache';
import type { DiagramLink } from '../lib/explanation-diagrams';

/**
 * The PR's dependency and call-graph diff (lib/dependency-graph.ts), built from the code: the module graph, and the
 * call graph a switch away, through the Explanation's own diagram card (components/ExplanationDiagrams.tsx), which adds
 * the legend, the summary line, the folds and the list (components/DependencyChange.tsx), and what the graph left out.
 *
 * - The Explanation's overview (`full` off) shows only what changed (`overviewDependencyDiagrams`): no test files, no
 *   unchanged edges, hubs as notes, grouped by folder or as a list when large, and a link to the full graph.
 * - Changes' Dependencies view (`full`) shows the whole view with one hop of context, the call graph even when no
 *   call changed, and a Show tests switch.
 */
export function DependencyGraphCard({
  graph,
  full = false,
  canShowCode,
  onShowCode,
  onOpenInChanges,
  onOpenFull,
}: {
  graph: DependencyGraph;
  /** Changes' Dependencies view: the full view, the call graph even when no call changed, and Show tests. */
  full?: boolean;
  canShowCode?: (link: DiagramLink) => boolean;
  onShowCode?: (link: DiagramLink) => void;
  onOpenInChanges?: (link: DiagramLink) => void;
  /** The overview's "Full graph in Changes": opens Changes' Dependencies view. */
  onOpenFull?: () => void;
}) {
  const [showTests, setShowTests] = useState(true);
  const hasTests = useMemo(() => full && [...graph.modules.nodes, ...graph.calls.nodes].some((node) => isTestNode(node.id)), [graph, full]);
  const diagrams = useMemo(() => {
    if (!full) return overviewDependencyDiagrams(graph);
    const shown = showTests ? graph : { ...graph, modules: withoutTests(graph.modules), calls: withoutTests(graph.calls) };
    return dependencyDiagrams(shown, { allCalls: true });
  }, [graph, full, showTests]);
  const [choice, setChoice] = useState<'modules' | 'calls'>(() => (diagrams[0]?.id === 'dependencies-calls' ? 'calls' : 'modules'));
  const diagram = diagrams.find((d) => d.id === `dependencies-${choice}`) ?? diagrams[0];
  // With tests shown there is always a view (DependencyGraphPanel checks); the message is for Show tests off.
  if (!diagram && (!hasTests || showTests)) return null;
  const dropped = graph.stats.ambiguousCalls + graph.stats.unresolvedCalls;
  // The overview's own view is small: the full view's cap notes are Changes'.
  const notes = full ? graph.notes : graph.notes.filter((note) => !isCapNote(note));
  const bar = (diagrams.length > 1 || hasTests || onOpenFull) && (
    <div className="dependency-graph-bar">
      {diagrams.length > 1 && (
        <div className="markdown-view-switch dependency-graph-switch" role="group" aria-label="Graph">
          {diagrams.map((d) => {
            const id = d.id === 'dependencies-calls' ? 'calls' : 'modules';
            return (
              <Button key={d.id} variant={diagram?.id === d.id ? 'secondary' : 'ghost'} size="sm" aria-pressed={diagram?.id === d.id} onClick={() => setChoice(id)}>
                {id === 'calls' ? 'Calls' : 'Modules'}
              </Button>
            );
          })}
        </div>
      )}
      {hasTests && (
        <button type="button" role="switch" aria-checked={showTests} className="dependency-list-switch dependency-tests-switch" data-on={showTests || undefined} onClick={() => setShowTests(!showTests)}>
          <span className="dependency-list-switch-track" aria-hidden="true">
            <span className="dependency-list-switch-thumb" />
          </span>
          Show tests
        </button>
      )}
      {onOpenFull && (
        <Button variant="outline" size="sm" className="dependency-graph-full" onClick={onOpenFull}>
          <Network aria-hidden="true" />
          Full graph in Changes
        </Button>
      )}
    </div>
  );
  if (!diagram)
    return (
      <div className="dependency-graph" data-mode="full">
        {bar}
        <p className="dependency-graph-status" role="status">
          Without test files, no imports or calls between definitions are left to show.
        </p>
      </div>
    );
  return (
    <div className="dependency-graph" data-mode={full ? 'full' : 'overview'}>
      <DiagramCard diagram={diagram} canShowCode={canShowCode} onShowCode={onShowCode} onOpenInChanges={onOpenInChanges}>
        {bar}
        {(notes.length > 0 || (diagram.id === 'dependencies-calls' && dropped > 0)) && (
          <ul className="dependency-graph-notes">
            {notes.map((note) => (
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
  return <DependencyGraphCard graph={graph} full canShowCode={canShowCode} onShowCode={onShowCode} />;
}
