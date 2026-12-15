import { useId, useState } from 'react';
import { ChevronRight, CircleAlert, CircleCheck, Clock3, Hourglass, UserCheck, UserX, type LucideIcon } from 'lucide-react';
import { PrStateIcon } from './PrStateIcon';
import { conflictIcon } from '../lib/interface-icons';
import { useCachedQueueSignals } from '../lib/use-queue-signals';
import { RAIL_CHECKS_LABEL, RAIL_REVIEW_LABEL, stackRail, type RailChecks, type RailReview } from '../lib/stack-rail';
import type { QueueSignals } from '../lib/queue-signals';
import type { ReviewSubject } from '../lib/workbench';
import { useStatusNow } from '../lib/status-clock';

const CHECK_ICON: Readonly<Record<RailChecks, [LucideIcon, string]>> = { failing: [CircleAlert, 'danger'], running: [Clock3, 'warning'], passed: [CircleCheck, 'success'] };
const REVIEW_ICON: Readonly<Record<RailReview, [LucideIcon, string]>> = { approved: [UserCheck, 'success'], changes: [UserX, 'danger'], 'waiting-on-you': [Hourglass, 'warning'] };

/** One status mark: its icon in the status colour, its words as the tooltip. The node's name carries them all. */
function Mark({ icon: Icon, tone, label }: { icon: LucideIcon; tone: string; label: string }) {
  return (
    <span className="stack-rail-mark" data-tone={tone} title={label}>
      <Icon size={13} aria-hidden="true" />
    </span>
  );
}

/**
 * The stack in a stacked PR's Summary sidebar: one node per PR, the top of the stack first, ending in the branch the
 * stack merges into. Each node shows its checks, review and conflicts as marks with tooltips, its number and title;
 * the shown PR is marked Current. A node opens its PR as the stack menu in the header does. It reads only the
 * status Gnosis already holds (lib/stack-rail.ts).
 */
export function StackRail({
  subject,
  currentUrl,
  account,
  signals,
  onOpen,
  onStack,
}: {
  subject: ReviewSubject;
  currentUrl: string;
  account: string | null;
  /** The shown PR's live status reads; the other PRs' come from the shared store. */
  signals: readonly QueueSignals[];
  onOpen: (url: string) => void;
  onStack: () => void;
}) {
  const cached = useCachedQueueSignals(account, subject.members, true);
  const now = useStatusNow();
  const rail = stackRail(subject, currentUrl, [...cached, ...signals], account, now);
  const id = useId();
  // In the narrow strip above the timeline the rail folds to one line, so the description stays near the top.
  const [stripOpen, setStripOpen] = useState(false);
  const at = rail.nodes.findIndex((node) => node.current);
  const current = at >= 0 ? rail.nodes.at(at) : undefined;
  return (
    <section className="stack-rail" aria-labelledby={`${id}-title`} data-stack-rail data-open={stripOpen || undefined}>
      <button type="button" className="sidebar-strip-toggle" aria-expanded={stripOpen} onClick={() => setStripOpen(!stripOpen)}>
        <ChevronRight size={14} aria-hidden="true" className="file-category-chevron" />
        <span>
          Stack
          {/* A place in the stack means something only in one chain. */}
          <span className="sidebar-strip-detail">
            {' · '}
            {current && rail.linear ? `#${current.member.number}, ${rail.nodes.length - at} of ${rail.nodes.length} from the base` : `${rail.nodes.length} PRs`}
          </span>
        </span>
      </button>
      <div className="stack-rail-heading">
        <h2 id={`${id}-title`}>Stack</h2>
        <span className="stack-rail-count">{rail.nodes.length} PRs</span>
        <button type="button" className="stack-rail-overview" data-pr-link={currentUrl} data-pr-stack onClick={onStack}>
          Stack overview
        </button>
      </div>
      {!rail.ordered ? (
        <p className="stack-rail-note">The order of these PRs is not clear, so they are listed as grouped.</p>
      ) : (
        !rail.linear && <p className="stack-rail-note">Not a single chain: each PR is listed above the PRs it builds on.</p>
      )}
      <ol className="stack-rail-list" data-strip-body aria-label={rail.ordered ? `Stack from top to base, ${rail.nodes.length} PRs` : `Stack, ${rail.nodes.length} PRs`}>
        {rail.nodes.map((node) => {
          const { member } = node;
          const name = `#${member.number} ${member.title}${node.current ? ', current PR' : ''}${node.statusText ? `. ${node.statusText}` : ''}`;
          return (
            <li key={member.url} className="stack-rail-node" data-pr-url={member.url} data-state={node.state} aria-current={node.current ? 'page' : undefined}>
              <button
                type="button"
                className="stack-rail-open" data-pr-link={member.url}
                aria-label={name}
                title={`#${member.number} ${member.title}`}
                onClick={() => {
                  if (!node.current) onOpen(member.url);
                }}
              >
                <span className="stack-rail-marker">
                  <PrStateIcon pr={member} size={14} decorative />
                </span>
                <span className="stack-rail-text">
                  <span className="stack-rail-line">
                    <span className="stack-rail-number">#{member.number}</span>
                    {node.current && <span className="stack-rail-current">Current</span>}
                    <span className="stack-rail-marks" data-stack-rail-status={node.statusText}>
                      {node.state === 'merged' || node.state === 'closed' ? (
                        <span className="stack-rail-finished">{node.state === 'merged' ? 'Merged' : 'Closed'}</span>
                      ) : (
                        <>
                          {node.checks && <Mark icon={CHECK_ICON[node.checks][0]} tone={CHECK_ICON[node.checks][1]} label={RAIL_CHECKS_LABEL[node.checks]} />}
                          {node.review && <Mark icon={REVIEW_ICON[node.review][0]} tone={REVIEW_ICON[node.review][1]} label={RAIL_REVIEW_LABEL[node.review]} />}
                          {node.conflicts && <Mark icon={conflictIcon} tone="danger" label="Merge conflicts" />}
                        </>
                      )}
                    </span>
                  </span>
                  <span className="stack-rail-title">{member.title}</span>
                </span>
              </button>
            </li>
          );
        })}
        {rail.base && (
          <li className="stack-rail-node stack-rail-base" aria-label={`Base branch ${rail.base}`}>
            <span className="stack-rail-marker" aria-hidden="true" />
            <span className="stack-rail-text">
              <span className="stack-rail-branch" title={rail.base}>
                {rail.base}
              </span>
            </span>
          </li>
        )}
      </ol>
    </section>
  );
}
