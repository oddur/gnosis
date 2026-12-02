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
import { useCheckHistory } from '../lib/use-check-history';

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

/**
 * The PR header's "Checks: ~12 min left": the longest time left of the PR's (or the stack's) running jobs. Nothing
 * when no running job has an estimate.
 */
export function ChecksRemaining({
  subject,
  checks: allChecks,
  active,
  onChecks,
}: {
  subject: Pick<ReviewSubject, 'kind' | 'members'>;
  checks: Partial<Record<string, PrChecks>>;
  /** Whether the header shows check results now (Summary or Checks); history is read only then. */
  active: boolean;
  onChecks: () => void;
}) {
  countRender('ChecksRemaining');
  // Only an open PR's checks for its current head count, as the header's readiness rollup does.
  const checks: Partial<Record<string, PrChecks>> = {};
  for (const member of subject.members) {
    const snapshot = allChecks[member.url];
    if (snapshot?.headSha === member.headSha && member.state === 'open' && !member.merged)
      checks[member.url] = snapshot;
  }
  const history = useCheckHistory(subject, checks, active);
  const items = subject.members.flatMap((member) =>
    (checks[member.url]?.checks ?? []).map((check) => ({ check, estimate: checkEstimate(check, history[member.url]) }))
  );
  const now = useStatusNow(active && items.some((item) => item.estimate && item.check.status === 'in_progress'));
  const summary = checksRemaining(items, now);
  if (!summary || !active) return null;
  return (
    <button type="button" className="checks-remaining" onClick={onChecks} title="Open Checks">
      Checks: {summary}
    </button>
  );
}
