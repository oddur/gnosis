import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import { WorkspaceIcon } from './WorkspaceIcon';
import { WorkbenchIcon } from './WorkbenchIcon';
import { useContext, useState } from 'react';
import { PrReadContext } from '../lib/pr-read-context';
import { Mail, MailOpen } from 'lucide-react';
import { AlarmClock, Copy, ExternalLink, Link, RefreshCw, Star, VolumeX } from 'lucide-react';
import { conflictIcon as ConflictIcon } from '../lib/interface-icons';
import { canSnooze, openSnoozePicker } from '../lib/snooze-picker';
import { prDeepLinks } from '../lib/deep-link';
import type { ReviewMember } from '../lib/workbench';
import { EntryActions, type EntryActionGroups } from './EntryActions';
import type { ComponentProps } from 'react';
import { isLocalUrl } from '../lib/local-url';
import { openConflictWorkspace } from '../lib/open-conflict-workspace';
import { offersConflictResolution, type MergeConflictState } from '../lib/merge-conflicts';
import { Bell } from 'lucide-react';
import { useRepositorySettings, type RepositoryContextValue } from '../lib/use-repository-settings';
import { REPOSITORY_NOTIFICATION_LEVELS, REPOSITORY_NOTIFICATION_SHORT_LABEL } from '../lib/notification-settings';
import { FolderGit2, FolderMinus } from 'lucide-react';
import { requestWorktreeRemoval, stackTopMember, worktreePrFor } from '../lib/pr-worktree';
import { requestPrWorktree } from '../lib/pr-worktree-flow';
import { LocalPrLinksRefContext } from './LocalPrBadge';
import type { PrWorktreeLink } from '../lib/local-pr-link';

export interface PrGenerationActions {
  onGenerateExplanation: () => unknown;
  onGenerateBriefing: () => unknown;
  explanationDisabled?: boolean;
  briefingDisabled?: boolean;
  stackBriefing?: boolean;
}
export type PrGenerationActionsFor = (members: ReviewMember[]) => PrGenerationActions;

/**
 * The star toggle, in one set of words wherever it is offered (the queue's menus and the Overview's): "Star PR #312"
 * and "Unstar PR #312", and for a stack "Star all PRs in this stack" and "Unstar PRs in this stack". Unstarring a stack
 * unstars every PR of it. `busy`: a star change is being saved, so the toggle waits rather than being dropped.
 */
export function starAction({ members, starred, busy, onStarChange }: {
  members: readonly ReviewMember[];
  starred: boolean;
  busy?: boolean;
  onStarChange: (members: ReviewMember[], starred: boolean) => unknown;
}): EntryActionGroups[number][number] {
  const stack = members.length > 1;
  return {
    label: stack ? (starred ? 'Unstar PRs in this stack' : 'Star all PRs in this stack') : `${starred ? 'Unstar' : 'Star'} PR #${members[0].number}`,
    icon: <Star size={15} />,
    disabled: busy,
    run: () => onStarChange([...members], !starred),
  };
}

export function prEntryActionGroups({
  members,
  starredUrls,
  busy,
  onStarChange,
  onMute,
  onSnooze,
  onRefresh,
  onGenerateExplanation,
  onGenerateBriefing,
  explanationDisabled,
  briefingDisabled,
  stackBriefing,
  onReview,
  reviewDisabled,
  onReadChange,
  onOpenTab,
  unread,
  repositories,
  conflictState,
  worktreeLink,
  edges,
}: Partial<PrGenerationActions> & {
  /**
   * Open in worktree (docs/local-work.md): the worktree a PR is linked to, if any. With it, the menu offers Open in
   * worktree (or Go to worktree) and Remove worktree…; a stack offers its top PR.
   */
  worktreeLink?: (url: string) => PrWorktreeLink | undefined;
  /** A stack's edges, to find its top PR. */
  edges?: readonly { parent: string; child: string }[];
  /** Offers "Notifications from org/repo: All / On me / None" (#385). */
  repositories?: RepositoryContextValue;
  members: ReviewMember[];
  starredUrls: ReadonlySet<string>;
  busy?: boolean;
  onStarChange: (members: ReviewMember[], starred: boolean) => unknown;
  onMute?: (members: ReviewMember[]) => unknown;
  /** Opens the Snooze picker. Wherever Mute is offered, Snooze is too, directly above it. */
  onSnooze?: (members: ReviewMember[]) => unknown;
  onRefresh?: () => unknown;
  onReview?: (member: ReviewMember) => unknown;
  reviewDisabled?: boolean;
  unread?: boolean;
  onReadChange?: (read: boolean) => unknown;
  onOpenTab?: () => unknown;
  /** Where GitHub's merge state is known, "Resolve conflicts…" is offered only for conflicts or a pending answer. */
  conflictState?: (member: ReviewMember) => MergeConflictState;
}): EntryActionGroups {
  if (!members.length) return [];
  const starred = members.some((m) => starredUrls.has(m.url));
  const stack = members.length > 1;
  const worktreeMember = worktreeLink ? (stack ? stackTopMember(members, edges ?? []) : members[0]) : undefined;
  const worktreeOpen = !!worktreeMember && !isLocalUrl(worktreeMember.url) && !worktreeMember.merged && worktreeMember.state === 'open';
  const linkedWorktree = worktreeMember ? worktreeLink?.(worktreeMember.url) : undefined;
  return [
    onOpenTab ? [{label:'Open in new tab',dismissBeforeRun:true,icon:<ExternalLink size={15}/>,run:onOpenTab}] : [],
    onReadChange ? [{ label: unread ? 'Mark as read' : 'Mark as unread', icon: unread ? <MailOpen size={15} /> : <Mail size={15} />, disabled: busy, run: () => onReadChange(!!unread) }] : [],
    onReview ? members.filter(member => !isLocalUrl(member.url)).map(member => ({
      label: `Review PR #${member.number}…`,
      icon: <WorkbenchIcon name="review" />,
      // Reviewing opens the PR, which hides this workspace: close the menu first, or it stays on screen over the review.
      dismissBeforeRun: true,
      disabled: reviewDisabled || member.merged || member.state !== 'open',
      run: () => onReview(member),
    })) : [],
    [
      ...(onGenerateExplanation
        ? [
            {
              label: 'Generate explanation',
              icon: <WorkspaceIcon tab="explanation" />,
              disabled: explanationDisabled,
              run: onGenerateExplanation,
            },
          ]
        : []),
      ...(onGenerateBriefing
        ? [
            {
              label: stackBriefing ? 'Generate stack briefing' : 'Generate briefing',
              icon: <WorkbenchIcon name="briefing" />,
              disabled: briefingDisabled,
              run: onGenerateBriefing,
            },
          ]
        : []),
    ],
    [
      starAction({ members, starred, busy, onStarChange }),
      ...(onRefresh
        ? [{ label: 'Refresh GitHub status', icon: <RefreshCw size={15} />, disabled: busy, run: onRefresh }]
        : []),
      ...(!stack && !isLocalUrl(members[0].url) && !members[0].merged && members[0].state === 'open' &&
      offersConflictResolution(conflictState?.(members[0]) ?? 'unchecked')
        ? [{ label: 'Resolve conflicts…', icon: <ConflictIcon size={15} />, disabled: busy, run: () => openConflictWorkspace(members[0].url) }]
        : []),
    ],
    [
      ...(worktreeOpen && worktreeMember
        ? [
            {
              label: linkedWorktree ? 'Go to worktree' : stack ? `Open #${worktreeMember.number} in worktree` : 'Open in worktree',
              icon: <FolderGit2 size={15} />,
              dismissBeforeRun: true,
              run: () => requestPrWorktree(worktreePrFor(worktreeMember)),
            },
          ]
        : []),
      ...(linkedWorktree && !linkedWorktree.worktree.main
        ? [
            {
              label: 'Remove worktree…',
              icon: <FolderMinus size={15} />,
              dismissBeforeRun: true,
              run: () =>
                requestWorktreeRemoval({
                  repo: linkedWorktree.repo,
                  path: linkedWorktree.path,
                  ...(linkedWorktree.worktree.branch ? { branch: linkedWorktree.worktree.branch } : {}),
                }),
            },
          ]
        : []),
    ],
    [
      ...(!stack
        ? [
            {
              label: 'Open on GitHub',
              icon: <ExternalLink size={15} />,
              run: () => window.electronAPI.openExternal(members[0].url),
            },
          ]
        : []),
      {
        label: stack ? 'Copy PR links' : 'Copy PR link',
        icon: <Copy size={15} />,
        run: () => navigator.clipboard.writeText(members.map((m) => m.url).join('\n')),
      },
      ...(prDeepLinks(members.map((m) => m.url)).length
        ? [
            {
              label: stack ? 'Copy Gnosis links' : 'Copy Gnosis link',
              icon: <Link size={15} />,
              run: () => navigator.clipboard.writeText(prDeepLinks(members.map((m) => m.url), window.electronAPI.linkScheme).join('\n')),
            },
          ]
        : []),
    ],
    // Beside Snooze and Mute: all three decide what reaches you.
    repositories ? repositoryNotificationActions(members, repositories) : [],
    onMute
      ? [
          ...(canSnooze(members) && !members.some((member) => isLocalUrl(member.url))
            ? [
                {
                  label: stack ? 'Snooze stack…' : 'Snooze PR…',
                  icon: <AlarmClock size={15} />,
                  disabled: busy,
                  dismissBeforeRun: true,
                  run: () => (onSnooze ? onSnooze(members) : openSnoozePicker({ groups: [members] })),
                },
              ]
            : []),
          {
            label: stack ? 'Mute stack' : 'Mute PR',
            icon: <VolumeX size={15} />,
            disabled: busy,
            run: () => onMute(members),
          },
        ]
      : [],
  ];
}
/** "Notifications from org/repo: All / On me / None", once per repository of the PRs. */
export function repositoryNotificationActions(members: readonly Pick<ReviewMember, 'repo' | 'url'>[], context: RepositoryContextValue) {
  const { notificationLevel, setNotificationLevel } = context;
  if (!notificationLevel || !setNotificationLevel) return [];
  const repos = [...new Map(members.filter((member) => !isLocalUrl(member.url)).map((member) => [member.repo.toLowerCase(), member.repo])).values()];
  return repos.flatMap((repo) => {
    const current = notificationLevel(repo).level;
    return REPOSITORY_NOTIFICATION_LEVELS.map((level) => ({
      label: `Notifications from ${repo}: ${REPOSITORY_NOTIFICATION_SHORT_LABEL[level]}`,
      icon: <Bell size={15} />,
      ...(level === current ? { detail: 'Current', disabled: true } : {}),
      run: () => setNotificationLevel(repo, level),
    }));
  });
}
export function PrEntryActions(
  props: Parameters<typeof prEntryActionGroups>[0] & {
    children?: ComponentProps<typeof EntryActions>['children'];
    onBeforeOpen?: () => void;
    /** Actions placed first, such as the PR header's actions that do not fit its row (#542). */
    extra?: EntryActionGroups;
    /** Actions placed last, such as the PR header's Close PR… or Reopen PR. */
    trailing?: EntryActionGroups;
  }
) {
  const tabs=useWorkspaceNavigation();
  const read = useContext(PrReadContext);
  // Read when the menu opens (a re-render), not on every Local work pass.
  const links = useContext(LocalPrLinksRefContext);
  const [, setOpened] = useState(0);
  const repositories = useRepositorySettings();
  const canMark = read && props.members.some(member => read.states[member.url]);
  const groups = prEntryActionGroups({ ...props, repositories: props.repositories ?? repositories, worktreeLink: props.worktreeLink ?? (links ? (url) => links.current?.links.get(url) : undefined), onOpenTab: props.onOpenTab ?? (tabs && props.members.length===1 && !isLocalUrl(props.members[0].url) ? ()=>tabs.open({kind:'home',url:props.members[0].url}) : undefined), ...(canMark ? {
        unread: props.members.some(member => read.states[member.url]?.unread.length),
        busy: props.busy || read.busy,
        onReadChange: value => read.change(props.members.map(member => member.url), value),
      } : {}) });
  return (
    <EntryActions
      onBeforeOpen={() => {
        setOpened((count) => count + 1);
        props.onBeforeOpen?.();
      }}
      label={props.members.length > 1 ? 'Stack actions' : `Actions for PR #${props.members[0]?.number}`}
      groups={[...(props.extra ?? []), ...groups, ...(props.trailing ?? [])]}
    >
      {props.children}
    </EntryActions>
  );
}
export function PrStarMarker({ members, starredUrls }: { members: ReviewMember[]; starredUrls: ReadonlySet<string> }) {
  const count = members.filter((m) => starredUrls.has(m.url)).length;
  return count ? (
    <span className="entry-star-marker" title={`${count} of ${members.length} PRs starred`}>
      <Star size={13} fill="currentColor" aria-label="Starred" />
    </span>
  ) : null;
}
