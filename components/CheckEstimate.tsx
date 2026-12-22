import { useStatusNow } from '../lib/status-clock';
import { countRender } from '../lib/render-count';
import {
  checkEstimate,
  checkProgress,
  checksRemaining,
  progressText,
  type CheckEstimate as Estimate,
} from '../lib/check-estimates';
import type { PrCheck, PrChecks } from '../lib/pr-checks';
import type { ReviewSubject } from '../lib/workbench';
import { currentCheckValues, useCheckHistory } from '../lib/use-check-history';
import { memo, useCallback, useLayoutEffect, useRef } from 'react';

/**
 * A GitHub Actions job's estimate after its status: "· ~6 min left" with a thin bar under it, "· taking longer than
 * usual (usually 8 min)", or nothing (a queued job keeps its "Queued" label). A leaf of its own: only it renders again
 * when the status clock ticks, never the list or the detail it sits in.
 */
export function CheckEstimate({
  check,
  estimate,
}: {
  check: Pick<PrCheck, 'kind' | 'status' | 'startedAt' | 'workflowRun'>;
  estimate: Estimate | undefined;
}) {
  countRender('CheckEstimate');
  const now = useStatusNow(check.status === 'in_progress' && !!estimate);
  const progress = checkProgress(check, estimate, now);
  if (!progress) return null;
  return (
    <>
      {' · '}
      <span
        className={`check-estimate${progress.kind === 'overdue' ? ' is-overdue' : ''}`}
        data-progress={progress.kind}
      >
        {progressText(progress)}
      </span>
      {progress.kind === 'running' && (
        <span className="check-estimate-bar" aria-hidden="true">
          <span style={{ transform: `scaleX(${progress.fraction})` }} />
        </span>
      )}
    </>
  );
}

type RemainingItem = { check: PrCheck; estimate: Estimate | undefined };

/** The header's countdown text: the leaf that ticks with the status clock. */
function RemainingLabel({ items, onChecks }: { items: RemainingItem[]; onChecks: () => void }) {
  countRender('ChecksRemainingLabel');
  const now = useStatusNow(items.some((item) => item.estimate && item.check.status === 'in_progress'));
  const summary = checksRemaining(items, now);
  if (!summary) return null;
  return (
    <button type="button" className="checks-remaining" onClick={onChecks} title="Open Checks">
      Checks: {summary}
    </button>
  );
}

interface ChecksRemainingProps {
  subject: Pick<ReviewSubject, 'kind' | 'members'>;
  checks: Partial<Record<string, PrChecks>>;
  /** Whether the header shows check results now (Summary or Checks); history is read only then. */
  active: boolean;
  onChecks: () => void;
}
/**
 * The PR header's "Checks: ~12 min left": the longest time left of the PR's (or the stack's) running jobs. Nothing
 * when no running job has an estimate. Only an open PR's checks for its current head count, as the header's readiness
 * rollup does. Memoized on the members' check results, so the header's own clock ticks don't rebuild it; only the
 * label ticks.
 */
export const ChecksRemaining = memo(
  function ChecksRemaining({ subject, checks: allChecks, active, onChecks }: ChecksRemainingProps) {
    countRender('ChecksRemaining');
    const latest = useRef(onChecks);
    useLayoutEffect(() => {
      latest.current = onChecks;
    });
    const open = useCallback(() => latest.current(), []);
    const checks = currentCheckValues(subject, allChecks);
    const history = useCheckHistory(subject, checks, active);
    if (!active) return null;
    const items = subject.members.flatMap((member) =>
      (checks[member.url]?.checks ?? []).map((check) => ({
        check,
        estimate: checkEstimate(check, history[member.url]),
      }))
    );
    return <RemainingLabel items={items} onChecks={open} />;
  },
  (previous, next) =>
    previous.subject === next.subject &&
    previous.active === next.active &&
    next.subject.members.every((member) => previous.checks[member.url] === next.checks[member.url])
);
