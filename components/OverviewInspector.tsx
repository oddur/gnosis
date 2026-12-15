import { AlarmClock, ArrowRight, MessageSquare, Star, X } from 'lucide-react';
import { githubAvatarUrl } from '../lib/github-profile';
import { plainText } from '../lib/guided-session';
import { checkSummaryIcons, subjectIcons } from '../lib/interface-icons';
import { waitingLabel } from '../lib/overview';
import type { StarredLine } from '../lib/overview-starred';
import type { SinceEvent } from '../lib/since-log';
import type { ReviewMember } from '../lib/workbench';
import { EntryActions, type EntryActionGroups } from './EntryActions';
import { PrStateIcon } from './PrStateIcon';
import { Avatar, AvatarFallback, AvatarImage } from './ui/avatar';
import { Button } from './ui/button';

interface OverviewInspectorProps {
  line: StarredLine;
  members: readonly ReviewMember[];
  now: number;
  events: readonly SinceEvent[];
  menu: EntryActionGroups;
  starred: boolean;
  starBusy: boolean;
  onStar?: (members: readonly ReviewMember[], starred: boolean) => void;
  onOpen: () => void;
  onSelect: (url: string) => void;
  onDismiss: () => void;
  onSnooze: () => void;
}

const activity = {
  'review-requested': 'Review requested',
  reply: 'Replied',
  'checks-red': 'Checks failed',
  'checks-green': 'Checks passed',
  merged: 'Merged',
};
const Stack = subjectIcons.stack;

/** The preview uses the same head-specific state as Starred. Each action here targets just the displayed PR. */
export function OverviewInspector({ line, members, now, events, menu, starred, starBusy, onStar, onOpen, onSelect, onDismiss, onSnooze }: OverviewInspectorProps) {
  const { member, check } = line;
  const stack = members.length > 1;
  const recent = events.filter((event) => event.url === member.url).slice(0, 4);
  const Check = check && checkSummaryIcons[check.state];
  const description = member.description && plainText(member.description.slice(0, 2048));
  const action = line.actionNumber ? 'Open' : line.action === 'review' ? 'Review' : line.action === 'rereview' ? 'Re-review' : line.action === 'reply' ? 'Reply' : 'Open';
  const starLabel = `${starred ? 'Unstar' : 'Star'} PR #${member.number}`;
  return (
    <aside className="overview-inspector" aria-label="PR inspector" data-inspected-pr={member.url}>
      <div className="inspector-bar">
        {stack ? <><Stack size={15} aria-hidden="true" />Stack · {members.length} PRs</> : <><PrStateIcon pr={member} size={15} decorative />Pull request</>}
        <div className="inspector-tools">
          {onStar && (
            <button type="button" className="workbench-icon" disabled={starBusy} title={starLabel} aria-label={starLabel} onClick={() => onStar([member], !starred)}>
              <Star size={15} fill={starred ? 'currentColor' : 'none'} aria-hidden="true" />
            </button>
          )}
          <EntryActions label={`Inspector actions for #${member.number}`} groups={menu} />
          <button type="button" className="workbench-icon" title="Close inspector · Esc" aria-label="Close inspector" onClick={onDismiss}><X size={15} /></button>
        </div>
      </div>
      <div className="inspector-detail">
        <div className="inspector-repo">{member.repo} <span>#{member.number}</span></div>
        <h2>{member.title}</h2>
        <div className="inspector-byline">
          {member.author && <>
            <Avatar size="sm">
              <AvatarImage src={githubAvatarUrl(member.author)} alt="" referrerPolicy="no-referrer" />
              <AvatarFallback>{member.author[0].toUpperCase()}</AvatarFallback>
            </Avatar>
            <span>{member.author}</span>
          </>}
          {line.since > 0 && <time title={new Date(line.since).toLocaleString()}>{waitingLabel(line.since, now)}</time>}
          {!!line.comments && <span className="inspector-comments"><MessageSquare size={13} aria-label="Comments" />{line.comments}</span>}
        </div>
        <div className="inspector-status">
          <strong>{line.why}</strong>
          {check && Check && <span className={`queue-checks is-${check.state}`} title={check.spoken}><Check size={14} aria-hidden="true" />{check.label}</span>}
        </div>
        <div className="inspector-changes">
          {member.headBranch && member.baseBranch && <span>{member.baseBranch} ← {member.headBranch}</span>}
          {member.changedFileCount !== undefined && <span>{member.changedFileCount} {member.changedFileCount === 1 ? 'file' : 'files'}</span>}
          {member.additions !== undefined && <span className="text-success">+{member.additions}</span>}
          {member.deletions !== undefined && <span className="text-danger">−{member.deletions}</span>}
        </div>
        {description && <p className="inspector-description">{description}</p>}
        <div className="inspector-actions">
          <Button size="sm" onClick={onOpen}>{action} #{member.number}<ArrowRight size={14} aria-hidden="true" /></Button>
          <Button size="sm" variant="outline" onClick={onSnooze}><AlarmClock size={14} aria-hidden="true" />Snooze</Button>
        </div>
      </div>
      {stack && (
        <div className="inspector-stack">
          <h3>Merge order <span>{members.length} PRs</span></h3>
          <ol>
            {members.map((each) => (
              <li key={each.url}>
                <button type="button" aria-current={each.url === member.url ? 'true' : undefined} onClick={() => onSelect(each.url)} title={`${each.repo} #${each.number} · ${each.title}`}>
                  <PrStateIcon pr={each} size={14} decorative />
                  <span>#{each.number}</span>
                  <span>{each.title}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
      {recent.length > 0 && (
        <div className="inspector-activity">
          <h3>Latest activity</h3>
          {recent.map((event) => (
            <p key={event.key}>
              <span>{event.actor && `${event.actor} · `}{activity[event.type]}</span>
              <time title={new Date(event.at).toLocaleString()}>{waitingLabel(event.at, now)}</time>
            </p>
          ))}
        </div>
      )}
    </aside>
  );
}
