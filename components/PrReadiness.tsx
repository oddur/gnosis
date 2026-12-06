import { LoadingIndicator } from './LoadingState';
import type { ReactNode } from 'react';
import { PrActions } from './PrActions';
import { DiffStats } from './DiffStats';
import { ChevronDown, CircleCheck, CircleHelp, CircleAlert, Clock3, GitPullRequest } from 'lucide-react';
import { conflictIcon as ConflictIcon } from '../lib/interface-icons';
import type { ReviewMember } from '../lib/workbench';
import type { PrStatus } from '../lib/types';
import { githubFailureMessage } from '../lib/github-feedback';
import type { QueueSignals } from '../lib/queue-signals';
import { FAILING_CHECKS_DETAIL, mergeReadiness } from '../lib/merge-readiness';
import { ReadinessBadge, ReadinessCheckedAt } from './MergeReadiness';
import { useStatusNow } from '../lib/status-clock';
import { useGitHubAccess, startGitHubSignIn } from '../lib/use-github-access';
import { useWorkflowFiles } from '../lib/use-workflow-files';
import { GitHubScopePrompt } from './GitHubScopePrompt';
import { BulkCheckRerun } from './BulkCheckRerun';
import { failingChecksLine, type PrChecks } from '../lib/pr-checks';



export function PrReadiness({
  member,
  status,
  signals,
  error,
  onRetry,
  compact = false,
  evidence,
  checks: checkRead,
}: {
  member: ReviewMember;
  status?: PrStatus;
  signals?: QueueSignals;
  error?: string;
  onRetry?: () => void;
  compact?: boolean;
  evidence?: ReactNode;
  /** The checks read for this PR, so the band names its failing checks and offers to rerun them (#690). */
  checks?: PrChecks;
}) {
  const currentSignals =
    signals && (!status?.signals || signals.checkedAt >= status.signals.checkedAt) ? signals : status?.signals;
  // The same clock as the page header, so both agree on whether this status is out of date.
  const now = useStatusNow();
  const access = useGitHubAccess();
  const workflowFiles = useWorkflowFiles(member);
  const readiness = mergeReadiness(member, currentSignals, now, access, workflowFiles);
  // GitHub reports BLOCKED though everything Gnosis can see is met, and the sign-in lacks read:org or workflow.
  // "Sign in again" starts sign-in at once, as it does in the GitHub account dialog.
  const scopePrompt = readiness.signIn && <GitHubScopePrompt onSignIn={startGitHubSignIn} />;
  const rollup = currentSignals?.headSha === member.headSha ? currentSignals.checks : undefined;
  const checks = rollup
    ? !rollup.total
      ? 'No checks reported'
      : rollup.state === 'success'
        ? 'Checks passed'
        : rollup.state === 'failure'
          ? 'Checks failing'
          : rollup.state === 'pending'
            ? 'Checks running'
            : 'Checks need inspection'
    : !status
      ? error
        ? 'Checks unavailable'
        : onRetry
          ? 'Loading checks…'
          : 'Checks not saved'
      : !status.ciChecks.length
        ? 'No checks reported'
        : status.ciConclusion === 'success'
          ? 'Checks passed'
          : status.ciConclusion === 'failure'
            ? 'Checks failing'
            : status.ciConclusion === 'pending'
              ? 'Checks running'
              : 'Checks need inspection';
  const conclusion = rollup?.state ?? status?.ciConclusion;
  const CheckIcon =
    conclusion === 'failure'
      ? CircleAlert
      : conclusion === 'pending'
        ? Clock3
        : (rollup?.total || status?.ciChecks.length) && conclusion === 'success'
          ? CircleCheck
          : CircleHelp;
  const mergeable = currentSignals?.readiness
    ? currentSignals.readiness.mergeable === 'UNKNOWN'
      ? null
      : currentSignals.readiness.mergeable === 'MERGEABLE'
    : (status ?? member).mergeable;
  // The final ready-state detail restates the verdict. Keep optional-update facts.
  // The generic "Open GitHub to see which checks…" gives way to the failing checks by name when Gnosis has read them.
  const failingLine = failingChecksLine(checkRead, member.headSha);
  const summaryDetails = (readiness.ready ? readiness.details.slice(0, -1) : readiness.details).map((detail) =>
    detail === FAILING_CHECKS_DETAIL && failingLine ? failingLine : detail
  );
  // Summary's readiness is information only: the PR's actions are in the header on every tab (#542).
  if (compact)
    return (
      <section className="pr-readiness pr-readiness-compact" aria-label={`Review readiness for PR #${member.number}`}>
        <div className="pr-summary-decision">
          <div className="pr-merge-detail">
            <div className="pr-summary-decision-heading">
              <ReadinessBadge readiness={readiness} />
              <ReadinessCheckedAt readiness={readiness} updating={!!status?.stale && !error} />
            </div>
            {/* Folded, the band shows its reasons on one ellipsized line: the tooltip has them all, and the count says
                how many there are (#690). */}
            {summaryDetails.length > 0 && (
              <ul title={summaryDetails.join('\n')}>
                {summaryDetails.map((detail) => (
                  <li key={detail}>{detail}</li>
                ))}
              </ul>
            )}
            {summaryDetails.length > 1 && (
              <span className="pr-merge-detail-count" aria-hidden="true" title={summaryDetails.join('\n')}>{summaryDetails.length} reasons</span>
            )}
            {scopePrompt}
            {failingLine && checkRead && onRetry && (
              <BulkCheckRerun members={[member]} values={{ [member.url]: checkRead }} onChanged={onRetry} />
            )}
            {(!readiness.ready || readiness.stale) && (
              <a className="pr-merge-requirements" href={member.url} target="_blank" rel="noopener noreferrer">
                Merge requirements on GitHub
              </a>
            )}
          </div>
        </div>
        {error && (
          <div className="pr-status-error" role="status">
            <p>{githubFailureMessage(error)}</p>
            {onRetry && <button onClick={onRetry}>Retry GitHub status</button>}
          </div>
        )}
        {evidence}
      </section>
    );
  return (
    <section className="pr-readiness" aria-label={`Review readiness for PR #${member.number}`}>
      <div className="pr-merge-detail">
        <ReadinessBadge readiness={readiness} />
        <ul>
          {readiness.details.map((detail) => (
            <li key={detail}>{detail}</li>
          ))}
        </ul>
        {scopePrompt}
        <div className="pr-merge-detail-actions">
          <ReadinessCheckedAt readiness={readiness} updating={!!status?.stale && !error} />
          <a href={member.url} target="_blank" rel="noopener noreferrer">
            View merge requirements on GitHub
          </a>
        </div>
      </div>
      <div className="pr-readiness-row">
        {status?.ciChecks.length ? (
          <details className="pr-checks">
            <summary>
              <CheckIcon size={14} />
              <span>{checks}</span>
              <ChevronDown size={12} className="pr-check-chevron" />
            </summary>
            <ul>
              {status.ciChecks.map((check, index) => (
                <li key={index}>
                  {check.url ? (
                    <a href={check.url} target="_blank" rel="noopener noreferrer">
                      {check.name}
                    </a>
                  ) : (
                    check.name
                  )}
                  <span>{check.conclusion ?? (check.status === 'in_progress' ? 'Running' : check.status)}</span>
                </li>
              ))}
            </ul>
            {rollup && rollup.total > status.ciChecks.length && (
              <p className="text-muted-foreground">
                Showing {status.ciChecks.length} of {rollup.total} checks.{' '}
                <a href={`${member.url}/checks`} target="_blank" rel="noopener noreferrer">
                  View all checks on GitHub
                </a>
              </p>
            )}
          </details>
        ) : (
          <span>
            {(status || rollup || error || !onRetry) && <CheckIcon size={14} />}
            {!status && !rollup && !error && onRetry ? <LoadingIndicator>{checks}</LoadingIndicator> : checks}
          </span>
        )}
        <span>
          {(status || error || !onRetry) && <GitPullRequest size={14} />}
          {status
            ? `${status.reviewSummary.approved} ${status.reviewSummary.approved === 1 ? 'approval' : 'approvals'}`
            : error
              ? 'Reviews unavailable'
              : onRetry
                ? <LoadingIndicator>Loading reviews…</LoadingIndicator>
                : 'Reviews not saved'}
          {!!status?.reviewSummary.changesRequested && ` · ${status.reviewSummary.changesRequested} changes requested`}
        </span>
        <span>
          {mergeable === false ? (
            <ConflictIcon size={14} aria-hidden="true" className="is-conflict" />
          ) : mergeable ? (
            <CircleCheck size={14} />
          ) : (
            <CircleHelp size={14} />
          )}
          {mergeable === null ? 'Conflicts not checked' : mergeable ? 'No conflicts' : 'Merge conflicts'}
        </span>
        <span>
          {member.changedFileCount === undefined ? (
            `${member.commitCount} commits`
          ) : (
            <>
              {member.changedFileCount} files ·{' '}
              <DiffStats additions={member.additions ?? 0} deletions={member.deletions ?? 0} /> lines
            </>
          )}
        </span>
      </div>
      <PrActions key={member.url} member={member} onChanged={onRetry} />
      {error && (
        <div className="pr-status-error" role="status">
          <p>{githubFailureMessage(error)}</p>
          {onRetry && <button onClick={onRetry}>Retry GitHub status</button>}
        </div>
      )}
    </section>
  );
}
