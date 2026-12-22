import { ArrowLeft, ArrowRight, ScanSearch, Workflow } from 'lucide-react';
import { Button } from './ui/button';

export interface WorkflowRelation {
  id: string;
  name: string;
  label: string;
  outside?: boolean;
}

export function WorkflowDetailNavigation({
  count,
  position,
  onMove,
  prerequisites,
  dependants,
  onReveal,
  onClose,
  onTrace,
  tracing,
  showRelations = true,
}: {
  /** External checks have no dependency data, so there is nothing to summarise. */
  showRelations?: boolean;
  count: number;
  position: number;
  onMove: (direction: 1 | -1) => void;
  prerequisites: WorkflowRelation[];
  dependants: WorkflowRelation[];
  onReveal: (id: string) => void;
  onClose: () => void;
  onTrace?: () => void;
  tracing?: boolean;
}) {
  const summary = [
    prerequisites.length ? `Needs: ${prerequisites.map((n) => n.name).join(', ')}` : 'No mapped prerequisites',
    dependants.length ? `Feeds: ${dependants.map((n) => n.name).join(', ')}` : 'No mapped dependants',
  ].join(' · ');
  return (
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <nav className="workflow-issue-navigation" aria-label="Navigate workflow issues">
        <Button size="sm" variant="ghost" aria-label="Previous issue" disabled={!count} onClick={() => onMove(-1)}>
          <ArrowLeft size={14} /> <span>Previous</span>
        </Button>
        <span role="status">
          {position >= 0
            ? `Issue ${position + 1} of ${count}`
            : count
              ? `${count} ${count === 1 ? 'issue' : 'issues'} in view`
              : 'No issues in view'}
        </span>
        <Button size="sm" variant="ghost" aria-label="Next issue" disabled={!count} onClick={() => onMove(1)}>
          <span>Next</span> <ArrowRight size={14} />
        </Button>
        {onTrace && (
          <Button
            size="sm"
            variant="ghost"
            className="workflow-trace-toggle"
            onClick={onTrace}
            title={tracing ? 'Return to the full workflow' : 'Trace prerequisites and dependants'}
          >
            {tracing ? (
              <>
                <Workflow size={14} /> Full graph
              </>
            ) : (
              <>
                <ScanSearch size={14} /> Trace
              </>
            )}
          </Button>
        )}
      </nav>
      {showRelations && (
        <details className="workflow-detail-relations">
          <summary title={summary}>{summary}</summary>
          {(
            [
              ['Prerequisites', prerequisites],
              ['Dependants', dependants],
            ] as const
          ).map(([label, relations]) => (
            <div key={label}>
              <strong>{label}</strong>
              {relations.length ? (
                <ul>
                  {relations.map((n) => (
                    <li key={n.id}>
                      <span>
                        {n.name} · {n.label}
                        {n.outside ? ' · Outside this view' : ''}
                      </span>
                      {n.outside && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => onReveal(n.id)}
                          aria-label={`Reveal prerequisite ${n.name}`}
                        >
                          Reveal
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>None mapped in this workflow.</p>
              )}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
