import { useState } from 'react';
import { Package, TriangleAlert } from 'lucide-react';
import type { DependencySummary, DependencyRisk } from '../lib/dependency-summary';

/** Chips shown before "N more": a lockfile that adds many packages lists them all on request. */
const CHIP_LIMIT = 8;

/**
 * A lockfile's dependency summary (lib/dependency-summary.ts), above its diff in Changes and in Explanation diffs alike:
 * the one line of what changed, and a chip for each change that matters for security, which goes to its line. Those
 * lines never fold; the rest of the lockfile folds under the summary when Dependency bumps is on.
 */
export function DependencySummaryBar({ summary, onGo }: { summary: DependencySummary; onGo?: (risk: DependencyRisk) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? summary.risks : summary.risks.slice(0, CHIP_LIMIT);
  const more = summary.risks.length - shown.length;
  return (
    <div
      className="diff-gap dependency-summary"
      role="group"
      aria-label={`Dependencies: ${summary.line}`}
      data-dependency-summary={summary.format}
      data-dependency-risks={summary.risks.length}
    >
      <div className="diff-gap-trailing dependency-summary-body">
        <span className="dependency-summary-line">
          <Package className="diff-noise-icon" size={13} strokeWidth={2} aria-hidden="true" />
          <span className="diff-noise-label" data-dependency-line="">
            {summary.line}
          </span>
        </span>
        {summary.risks.length > 0 && (
          <ul className="dependency-risks" aria-label="Always shown for security">
            {shown.map((risk, index) => (
              <li key={`${risk.kind}:${risk.label}:${index}`}>
                <button
                  type="button"
                  className="dependency-risk"
                  data-dependency-risk={risk.kind}
                  data-risk-line={`${risk.side === 'before' ? 'b' : 'a'}${risk.line}`}
                  disabled={!onGo}
                  title={`${risk.label}. Go to line ${risk.line.toLocaleString('en-US')}.`}
                  onClick={() => onGo?.(risk)}
                >
                  <TriangleAlert size={12} aria-hidden="true" />
                  <span>{risk.label}</span>
                </button>
              </li>
            ))}
            {more > 0 && (
              <li>
                <button type="button" className="diff-context-button diff-gap-text" data-dependency-more="" onClick={() => setAll(true)}>
                  {more.toLocaleString('en-US')} more
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
