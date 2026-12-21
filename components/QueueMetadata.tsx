import { RepositoryBadge, PrBadge } from './EntityBadge';
import { checkSummaryIcons } from '../lib/interface-icons';
import { checkSummaryState } from '../lib/check-summary';
import type { ReactNode } from 'react';
import { MessageSquare, RefreshCw, Reply, UserRound } from 'lucide-react';
import { GitHubAuthor } from './GitHubAuthor';
import type { QueueItem, ReviewSubject } from '../lib/workbench';
import { useQueueSignals } from '../lib/use-queue-signals';
import { prCommentTotal, QUEUE_SIGNALS_TTL } from '../lib/queue-signals';
import { timeAgo } from '../lib/utils';
import { readinessLabel, subjectReadiness } from '../lib/merge-readiness';
import { subjectReviewStatuses } from '../lib/pr-review-status';
import { queueStatusLead, queueStatusRest, reviewStatusLabel } from '../lib/queue-status';
import { ReadinessBadge } from './MergeReadiness';
import { ReviewGroupBadge, reviewStaleLabel } from './PrReviewStatus';

/**
 * A row's signals, derived once (#690): its checks cell, its status lead and the rest. The queue row and the briefing
 * drawer read this one summary, so a row that says "3 failed" never sits beside a drawer that says "CI success".
 */
export function useSubjectSignals(subject: ReviewSubject, account: string | null) {
  const { ref, values, loaded } = useQueueSignals(
    account,
    subject.members.map((m) => ({ url: m.url, headSha: m.headSha }))
  );
  const stack = subject.kind === 'stack';
  const complete = values.length === subject.members.length;
  const total = values.reduce((n, value) => n + value.checks.total, 0);
  const passed = values.reduce((n, value) => n + value.checks.passed, 0);
  const skipped = values.reduce((n, value) => n + (value.checks.skipped ?? 0), 0);
  const stale = values.some((value) => Date.now() - value.checkedAt >= QUEUE_SIGNALS_TTL);
  const lastChecked = complete
    ? timeAgo(new Date(Math.min(...values.map((value) => value.checkedAt))).toISOString())
    : null;
  const state = checkSummaryState(values, complete);
  const failed = values.reduce((n, value) => n + (value.checks.failed ?? 0), 0);
  // The words in the row's fixed-width checks cell (src/globals.css): short, so sync changing them never changes the
  // cell's width. The tooltip and accessible name say it in full.
  const checkLabel = !complete
    ? loaded
      ? 'Unavailable'
      : 'Not loaded'
    : !total
      ? 'No checks'
      : state === 'failure' ? (failed ? `${failed} failed` : 'Failing') : `${passed + skipped}/${total}`;
  const checkDescription = !complete
    ? loaded
      ? 'Checks unavailable'
      : 'Checks not loaded'
    : `${passed} of ${total} checks passed${skipped ? `, ${skipped} skipped or neutral` : ''}${state === 'failure' ? ', some checks failed' : state === 'pending' ? ', checks pending' : ''}${stack ? ' across this stack' : ''}. Last checked ${lastChecked}.`;
  /** The checks in words, for a line of text rather than the row's narrow cell. */
  const checkWords = !complete
    ? loaded
      ? 'Checks unavailable'
      : 'Checks not loaded'
    : !total
      ? 'No checks'
      : state === 'failure'
        ? `${failed || 'Some'} ${failed === 1 ? 'check' : 'checks'} failed`
        : state === 'pending'
          ? `${passed + skipped} of ${total} checks done`
          : `${passed + skipped} of ${total} checks passed`;
  // One status leads (lib/queue-status.ts); the rest are read out after it and end its tooltip.
  const groups = subjectReviewStatuses(subject, values, !loaded && !!account);
  const readiness = subjectReadiness(subject, values);
  const lead = queueStatusLead(groups, readiness);
  const stacked = stack && subject.members.length > 1;
  const rest = queueStatusRest(groups, readiness, lead, stacked, reviewStaleLabel(subject));
  const leadLabel =
    lead?.kind === 'review'
      ? reviewStatusLabel(groups[lead.index].status, stacked ? groups[lead.index].members.length : undefined, reviewStaleLabel(subject))
      : lead?.kind === 'readiness'
        ? readinessLabel(readiness)
        : undefined;
  return { ref, values, loaded, complete, stale, state, checkLabel, checkDescription, checkWords, groups, readiness, lead, leadLabel, rest, stacked };
}

/** A PR's checks and status in one line of words, as its queue row has them: the briefing drawer's member line. */
export function SubjectSignalWords({ subject, account }: { subject: ReviewSubject; account: string | null }) {
  const { ref, checkWords, leadLabel } = useSubjectSignals(subject, account);
  return <span ref={ref}>{[checkWords, leadLabel].filter(Boolean).join(' · ')}</span>;
}

const updateDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const attentionLabels = {
  updated: { icon: RefreshCw, label: 'Updated' },
  requested: { icon: UserRound, label: 'Review requested' },
  reply: { icon: Reply, label: 'Needs reply' },
};

export function QueueMetadata({ dense, subject, account, onChecks, attention, markers, children }: {
  subject: ReviewSubject;
  account: string | null;
  onChecks?: () => void;
  attention?: QueueItem['attention'] | 'reply';
  dense: boolean;
  markers: ReactNode;
  children?: ReactNode;
}) {
  const { ref, values, state, stale, checkLabel, checkDescription, groups, readiness, lead, leadLabel, rest, stacked } = useSubjectSignals(subject, account);
  const member = subject.members[0];
  const stack = subject.kind === 'stack';
  const CheckIcon = checkSummaryIcons[state];
  const CheckControl = onChecks ? 'button' : 'span';
  const counts = subject.members.map(
    (m) => prCommentTotal(m, values.find((v) => v.url === m.url && v.headSha === m.headSha))
  );
  const comments = counts.every((n) => n !== undefined) ? counts.reduce<number>((n, count) => n + count, 0) : undefined;
  const updated = subject.members.reduce((latest, m) => (m.updatedAt > latest ? m.updatedAt : latest), member.updatedAt);
  const age = Number.isFinite(Date.parse(updated)) ? timeAgo(updated) : null;
  const author = subject.members.every(m => m.author === member.author) ? member.author : null;
  // A specific review decision or blocker takes priority over an inbox reason. Preserve the full verdict in the tooltip.
  const reason = attention && attention !== 'other' && (!lead || (lead.kind === 'readiness' && readiness.ready && !readiness.stale))
    ? attentionLabels[attention] : null;
  const note = rest.length ? `Also: ${rest.join(', ')}.` : undefined;
  const own = !!account && subject.members.some((m) => m.author.toLowerCase() === account.toLowerCase());
  return (
    <div ref={ref} className="queue-metadata">
      <div className="queue-metadata-line">
        <div className="queue-meta">
          <RepositoryBadge repo={member.repo} />
          {!stack && <>
            {!dense && <PrBadge url={member.url} number={member.number} title={member.title} />}
            <span className="sr-only"> opened {timeAgo(member.createdAt)} by </span>
          </>}
          {author && <>
            <span className="queue-meta-separator" aria-hidden="true" />
            <span className="queue-pr-author"><GitHubAuthor login={author} /></span>
          </>}
          {children}
        </div>
        {/* Signals line up down the list: status, checks, comments. Red is for what blocks you or others now (#690):
            on a row with none of your PRs, a failing check or a blocked merge is the author's to fix, in neutral ink. */}
        <div className="queue-signals" data-severity={own ? 'own' : 'others'}>
          <span className="queue-markers">{markers}</span>
          {/* Keep the column even when there is no lead. Defaults are only announced to assistive technology. */}
          <span className={`queue-status-line${lead || reason ? '' : ' is-quiet'}`} data-reason={reason ? attention : undefined} role="group" aria-label={stacked ? 'Stack status' : 'Status'}>
            {reason && <span className="queue-reason" title={[reason.label, leadLabel, note].filter(Boolean).join(' · ')}>
              <reason.icon size={14} aria-hidden="true" /><span>{reason.label}</span>
            </span>}
            {lead?.kind === 'review' && <ReviewGroupBadge group={groups[lead.index]} subject={subject} note={note} labelInTitle />}
            {lead?.kind === 'readiness' && <ReadinessBadge readiness={readiness} reviewStatusShown note={note} compact />}
            {rest.length > 0 && <span className="sr-only">{lead ? note : `${rest.join(', ')}.`}</span>}
          </span>
          <CheckControl onClick={onChecks} data-pr-link={onChecks ? `${member.url}/checks` : undefined} data-pr-stack={stacked || undefined}
            className={`queue-checks is-${state}${stale ? ' is-stale' : ''}`}
            title={checkDescription}
            aria-label={checkDescription}
          >
            <CheckIcon size={14} aria-hidden="true" />
            <span className="queue-checks-label">{checkLabel}</span>
          </CheckControl>
          <span className="queue-comments-cell">
            {comments !== undefined && comments > 0 && (
              <span
                className="queue-comments"
                title={`${comments} comment${comments === 1 ? '' : 's'}, including inline review comments${stack ? ' across this stack' : ''}`}
                aria-label={`${comments} comments, including inline review comments`}
              >
                <MessageSquare size={14} aria-hidden="true" />
                {comments > 99 ? '99+' : comments}
              </span>
            )}
          </span>
        </div>
        {age ? <time className="queue-updated" dateTime={updated} title={`Updated ${new Date(updated).toLocaleString()}`} aria-label={`Updated ${age}`}>
          {age === 'just now' ? 'now' : age.endsWith(' ago') ? age.slice(0, -4) : updateDate.format(new Date(updated))}
        </time> : <span className="queue-updated" aria-label="Update time unavailable">—</span>}
      </div>
    </div>
  );
}
