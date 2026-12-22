import type { ReactNode } from 'react';
import { GitBranch, ChevronRight } from 'lucide-react';
import { PrStateIcon } from './PrStateIcon';
import { BranchBadge, PrBadge, RepositoryBadge } from './EntityBadge';
import { stackDependencyOrder, stackMergeLabel, stackMergeTarget } from '../lib/stack-overview';
import type { QueueSignals } from '../lib/queue-signals';
import type { ReviewMember, ReviewSubject } from '../lib/workbench';
import { useIntent } from '../lib/use-predictions';
import { openIntent } from '../lib/navigation-graph';

export function StackDependencyChain({
  subject,
  signals,
  now,
  checking,
  currentUrl,
  matchingUrls,
  unreadUrls,
  onOpen,
  renderProgress,
  renderColumns,
  renderDetails,
}: {
  subject: ReviewSubject;
  signals: QueueSignals[];
  now: number;
  checking?: boolean;
  currentUrl?: string;
  matchingUrls?: string[];
  unreadUrls?: string[];
  onOpen: (member: ReviewMember) => void;
  renderProgress?: (member: ReviewMember) => ReactNode;
  renderColumns?: (member: ReviewMember) => ReactNode;
  renderDetails?: (member: ReviewMember) => ReactNode;
}) {
  const order = stackDependencyOrder(subject);
  const members = order.linear ? [...order.members].reverse() : order.members;
  const base = order.members.at(0);
  const baseTarget =
    base &&
    stackMergeTarget(
      subject,
      base,
      signals.find((signal) => signal.url === base.url),
      now
    );
  const mixedRepos = new Set(subject.members.map((member) => member.repo)).size > 1;
  // Resting on a member prepares that PR like a queue row.
  const intent = useIntent(`stack:${subject.id}`);
  const memberIntent = (member: ReviewMember) => ({
    ...intent.handlers(member.url === currentUrl ? null : openIntent(member.url, [member])),
    'data-pr-link': member.url,
  });
  const table = !!renderColumns;
  return (
    <div className={`stack-dependency-chain ${renderColumns ? 'stack-status-table' : ''}`} data-linear={order.linear}>
      {!order.linear && (
        <p className="stack-chain-note">This group is not a single linear chain. Dependencies are listed per PR.</p>
      )}
      {table && (
        // Column names appear once; each status cell also carries its own accessible group label.
        <div className="stack-columns-header" aria-hidden="true">
          <span />
          <span>Pull request</span>
          <span>Review</span>
          <span>Checks</span>
          <span>Branch</span>
        </div>
      )}
      <ol className="stack-overview-members" aria-label={order.linear ? 'Stack from tip to base' : 'PR dependencies'}>
        {members.map((member, index) => {
          const signal = signals.find((value) => value.url === member.url && value.headSha === member.headSha);
          const state = stackMergeLabel(member, signal, now, checking);
          const target = stackMergeTarget(subject, member, signal, now);
          const parents = subject.edges
            .filter((edge) => edge.child === member.url)
            .flatMap((edge) => subject.members.filter((parent) => parent.url === edge.parent))
            .filter((parent) => parent.url !== target.parent?.url);
          // In the full list the spine already shows a linear parent directly below; name only other bases.
          const spineParent = table && order.linear && !!target.parent && members[index + 1]?.url === target.parent.url;
          const finished = member.merged || member.state === 'closed';
          return (
            <li
              key={member.url}
              data-pr-url={member.url}
              aria-current={currentUrl === member.url ? 'page' : undefined}
              className={`stack-overview-member ${unreadUrls?.includes(member.url) ? 'is-unread' : ''} ${table && finished ? 'is-finished' : ''}`}
            >
              {/* The node shows the PR's GitHub state, like GitHub's stack list; readiness is written beside it. */}
              <span className="stack-chain-node">
                <PrStateIcon pr={member} size={16} />
              </span>
              <div className="stack-member-main">
                <div className="stack-member-title">
                  <PrBadge url={member.url} number={member.number} title={member.title} />
                  <button onClick={() => onOpen(member)} {...memberIntent(member)}>{member.title}</button>
                  {currentUrl === member.url && <span className="stack-current-label">Current PR</span>}
                </div>
                <div className="stack-member-branches">
                  {mixedRepos && <RepositoryBadge repo={member.repo} />}
                  <BranchBadge branch={member.headBranch} repo={member.headRepo} />
                  {!spineParent && <span>into</span>}
                  {spineParent ? null : target.parent ? (
                    <button className="stack-parent-link" onClick={() => target.parent && onOpen(target.parent)} {...memberIntent(target.parent)}>
                      #{target.parent.number}
                    </button>
                  ) : (
                    <BranchBadge branch={target.branch} repo={member.baseRepo} />
                  )}
                  {!order.linear && parents.length > 0 && (
                    <span>{target.parent ? 'Also builds on' : 'Builds on'} {parents.map((parent) => `#${parent.number}`).join(', ')}</span>
                  )}
                  {matchingUrls && !matchingUrls.includes(member.url) && <span>Outside filters</span>}
                  {renderProgress && <span className="stack-member-progress">{renderProgress(member)}</span>}
                </div>
              </div>
              {renderColumns ? (
                <div className="stack-member-signals">{renderColumns(member)}</div>
              ) : (
                <div className="stack-member-status">
                  <span className={`stack-merge-state is-${state.tone}`} title={state.details.join(' ')}>
                    {state.label}
                  </span>
                  <button
                    className="workbench-icon"
                    onClick={() => onOpen(member)}
                    {...memberIntent(member)}
                    aria-label={`Open PR #${member.number}`}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              )}
              {renderDetails && <div className="stack-member-details">{renderDetails(member)}</div>}
            </li>
          );
        })}
      </ol>
      {order.linear && base && (
        <div className="stack-chain-base">
          <GitBranch size={16} aria-hidden="true" />
          <span>Base branch</span>
          <BranchBadge branch={baseTarget?.branch ?? base.baseBranch} repo={base.baseRepo} />
        </div>
      )}
    </div>
  );
}
