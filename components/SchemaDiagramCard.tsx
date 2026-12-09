import { useState, type ReactNode } from 'react';
import { LoadingIndicator } from './LoadingState';
import { SchemaDiffCards, type SchemaJumpSide } from './SchemaDiffCards';
import { hasSchemaContent } from '../lib/schema-diff';
import { readSchemaWithModel, retrySchemaReport, useSchemaReport } from '../lib/schema-report-cache';
import type { SchemaCardGroup } from '../lib/schema-card-groups';

export type { SchemaCardGroup } from '../lib/schema-card-groups';

/**
 * The schema card's frame in the diagram stack: its heading and kind, around the cards. The exported reader frames its
 * saved reports in it too (components/ExplanationSnapshotView.tsx).
 */
export function SchemaDiagramFrame({ children }: { children: ReactNode }) {
  return (
    <figure className="explanation-diagram-card" data-kind="schema" data-diagram-id="schema">
      <header className="explanation-diagram-head">
        <h3 className="explanation-diagram-title">What the migration does to the schema</h3>
        <span className="explanation-diagram-kind">Schema</span>
      </header>
      {children}
    </figure>
  );
}

/**
 * The Explanation's schema card (components/ExplanationDiagrams.tsx `DiagramStack`'s `schema`): the section's
 * migrations through the same SchemaDiffCards as Changes. Built by code, not by the diagram pipeline.
 */
export function SchemaDiagramCard({
  groups,
  onJump,
}: {
  groups: readonly SchemaCardGroup[];
  onJump?: (reviewPath: string, line: number, side: SchemaJumpSide) => void;
}) {
  return (
    <SchemaDiagramFrame>
      {groups.map((group) => (
        <SchemaGroup key={group.request.url + group.files.map((file) => file.reportPath).join('\u0000')} group={group} onJump={onJump} />
      ))}
    </SchemaDiagramFrame>
  );
}

function SchemaGroup({ group, onJump }: { group: SchemaCardGroup; onJump?: (reviewPath: string, line: number, side: SchemaJumpSide) => void }) {
  const [attempt, setAttempt] = useState(0);
  const state = useSchemaReport(group.request, attempt);
  if (!state || state.status === 'loading')
    return (
      <div className="schema-diff">
        <LoadingIndicator>Reading the schema…</LoadingIndicator>
      </div>
    );
  if (state.status === 'error')
    return (
      <div className="schema-diff">
        <p className="schema-notes" role="alert">
          The schema could not be read: {state.message}{' '}
          <button type="button" className="schema-line-link" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </button>
        </p>
      </div>
    );
  return (
    <>
      {group.files.map(({ reportPath, reviewPath }) => {
        const report = state.report.files.find((file) => file.path === reportPath);
        if (!report || (!report.unsupported && !hasSchemaContent(report) && !report.notes.length)) return null;
        return (
          <SchemaDiffCards
            key={reportPath}
            report={report}
            onJump={onJump && ((line, side) => onJump(reviewPath, line, side))}
            onReadWithModel={() => readSchemaWithModel(group.request)}
            onRetry={() => retrySchemaReport(group.request)}
          />
        );
      })}
    </>
  );
}
