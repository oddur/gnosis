import { memo, useReducer, type ReactNode } from 'react';
import { AlarmClock, ArrowRight, BookOpenCheck, ChevronDown, ChevronRight, Layers, Loader2, MessageSquare, Square, SquareCheck } from 'lucide-react';
import { backLine } from '../lib/snooze';
import { EntryActions, type EntryActionGroups } from './EntryActions';
import { PrEntryActions, PrStarMarker } from './PrEntryActions';
import { PrBadge } from './EntityBadge';
import { PrLabels } from './PrLabels';
import { QueueMetadata } from './QueueMetadata';
import { PrStateIcon } from './PrStateIcon';
import { UnreadPrMarker } from './UnreadPrMarker';
import { LocalPrBadge } from './LocalPrBadge';
import { awaitingReplyLabel, needsResponse } from '../lib/response-needed';
import { focusStackPr, matchingStackMembers } from '../lib/stack-workspace';
import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import { useMergeStates } from '../lib/use-queue-signals';
import type { ResponseIntent } from '../lib/feedback';
import type { SelectionModifiers } from '../lib/entry-selection';
import type { QueueFilters } from '../lib/queue-filters';
import { explanationStateLabel } from '../lib/since-read';
import { useOpenedVersion } from '../lib/use-since-read';
import type { QueueItem, ReviewMember, WorkbenchQueue } from '../lib/workbench';
import type { ComponentProps } from 'react';

/**
 * Stable callbacks for every row. HomePage creates them once and reads its latest state when
 * they run, so rows re-render only when their own props change.
 */
export interface QueueRowActions {
  select: (id: string, modifiers?: SelectionModifiers) => void;
  move: (direction: number, modifiers?: SelectionModifiers) => void;
  activate: (item: QueueItem) => void;
  openMember: (item: QueueItem, member: ReviewMember, modifiers: SelectionModifiers) => void;
  openChecks: (item: QueueItem) => void;
  openResponse: (item: QueueItem, intent: ResponseIntent) => void;
  toggleExpanded: (id: string) => void;
  selectAll: () => void;
  toggleSelect: (id: string, modifiers: SelectionModifiers) => void;
  /** Clears a multiple selection; returns false when nothing was selected. */
  clearSelection: () => boolean;
  contextSelect: (id: string) => void;
  menuGroups: (item: QueueItem) => EntryActionGroups;
  memberMenu: (member: ReviewMember) => Omit<ComponentProps<typeof PrEntryActions>, 'children'>;
  registerButton: (id: string, node: HTMLButtonElement | null) => void;
}

interface Props {
  item: QueueItem;
  dense: boolean;
  showSummaries: boolean;
  /** The keyboard selection. Part of the row's identity for memoization; `tabStop` derives from it. */
  focused: boolean;
  active: boolean;
  multiple: boolean;
  /** This row is part of a multiple selection, so its menu acts on every selected entry. */
  bulk: boolean;
  tabStop: boolean;
  expanded: boolean;
  selectedCount: number;
  account: string | null;
  filters: QueueFilters;
  starredUrls: ReadonlySet<string>;
  readStates: NonNullable<WorkbenchQueue['readStates']>;
  /** Changes whenever menu content would change, such as busy states, stars or sign-in. */
  menuKey: string;
  bulkMenu?: { groups: EntryActionGroups; description: ReactNode };
  actions: QueueRowActions;
}

declare global {
  interface Window {
    /** Browser checks count row renders when this is set. */
    __countRenders?: boolean;
    __queueRowRenders?: number;
  }
}

export const QueueRow = memo(function QueueRow({ item, dense, showSummaries, active, multiple, bulk, tabStop, expanded, selectedCount, account, filters, starredUrls, readStates, bulkMenu, actions }: Props) {
  if (window.__countRenders) window.__queueRowRenders = (window.__queueRowRenders ?? 0) + 1;
  const tabs = useWorkspaceNavigation();
  // Menu content reads HomePage state when the menu opens, so render once more on open.
  const [, refreshMenu] = useReducer((count: number) => count + 1, 0);
  const s = item.subject;
  // The version of its explanation the reader opened last: an update not opened yet says what it rewrote.
  const opened = useOpenedVersion(s.id);
  // Only stack rows under the merge filter subscribe, and they render only when one of their own states changes.
  const merge = useMergeStates(account, s.members, s.kind === 'stack' && filters.merge === 'conflicts');
  const matching = s.kind === 'stack' || filters.involvement === 'response' ? matchingStackMembers(item, filters, account, undefined, merge) : [];
  const snoozed = item.snoozedUrls ?? [];
  const markers = (members: ReviewMember[]) => (
    <>
      <UnreadPrMarker urls={members.filter(member => !snoozed.includes(member.url)).map(member => member.url)} />
      <PrStarMarker members={members} starredUrls={starredUrls} />
    </>
  );
  const reply = s.members.some(m => !snoozed.includes(m.url) && item.responses?.[m.url]?.awaitingReply);
  const back = Object.values(item.back ?? {}).find((value) => !!value);
  const explanation = item.review?.status === 'generating' ? 'Generating explanation'
    : item.review?.status === 'completed' ? explanationStateLabel(item.review, opened)
    : item.briefing?.status === 'generating' ? 'Generating briefing' : null;
  const labels = <PrLabels members={s.members} limit={3} quiet />;
  const stackCount = s.kind === 'stack' && <span className="queue-stack-count">{s.members.length} PRs</span>;
  const context = <>
    {explanation && <span className="queue-state" title={explanation}>
      {item.review?.status === 'completed' ? <BookOpenCheck size={14} /> : <Loader2 size={13} className="animate-spin" />}
      <span className="sr-only">{explanation}</span>
    </span>}
    {back && <span className="queue-snooze-back" title={backLine(back)}>
      <AlarmClock size={13} aria-hidden="true" /><span className="sr-only">{backLine(back)}</span>
    </span>}
  </>;
  const selectionCheck = active ? <SquareCheck size={16} className="queue-selection-check" aria-hidden="true" /> : <Square size={16} className="queue-selection-check" aria-hidden="true" />;
  return (
    <div data-attention={item.attention} className={`queue-item ${active ? 'is-selected' : ''} ${item.unreadUrls?.length ? 'is-unread' : ''} ${item.briefing?.status === 'generating' ? 'is-briefing-generating' : ''}`}>
      <EntryActions
        label={bulk ? `Actions for ${selectedCount} selected entries` : s.kind === 'stack' ? 'Stack actions' : `Actions for PR #${s.members[0].number}`}
        groups={bulk && bulkMenu ? bulkMenu.groups : actions.menuGroups(item)}
        description={bulk ? bulkMenu?.description : undefined}
        onBeforeOpen={() => { refreshMenu(); actions.contextSelect(s.id); }}
      >{menu => <div className="queue-row">
        {/* While several entries can be selected, a PR's check takes its state icon's place and a stack's check
            takes its stack icon's place, so titles do not move when selection starts or ends. */}
        {s.kind !== 'stack' ? <span className="queue-pr-gutter">{multiple ? selectionCheck : <PrStateIcon pr={s.members[0]} size={17} className="queue-pr-icon" />}</span> : <button
          className="queue-disclosure"
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${s.title}`}
          aria-expanded={expanded}
          aria-controls={`members-${s.id}`}
          onClick={() => actions.toggleExpanded(s.id)}
        >
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {multiple ? selectionCheck : <Layers size={16} aria-hidden="true" className="queue-stack-icon" />}
        </button>}
        <div className="queue-row-content"
          onClick={event => { if ((event.target as HTMLElement).closest('a,button')) return; actions.select(s.id, event); }}
          onDoubleClick={event => { if (event.shiftKey || event.metaKey || event.ctrlKey || (event.target as HTMLElement).closest('a,button')) return; actions.activate(item); }}>
        <div className="queue-row-heading">
        {dense && <span className="queue-reference">{stackCount || <PrBadge url={s.members[0].url} number={s.members[0].number} title={s.title} />}</span>}
        <button
          className="queue-row-main"
          ref={(node) => actions.registerButton(s.id, node)}
          aria-pressed={active}
          tabIndex={tabStop ? 0 : -1}
          aria-describedby="queue-keyboard-help"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              actions.move(e.key === 'ArrowDown' ? 1 : -1, e);
            } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
              e.preventDefault(); actions.selectAll();
            } else if ((e.metaKey || e.ctrlKey) && e.key === ' ') {
              e.preventDefault(); actions.toggleSelect(s.id, e);
            } else if (e.key === 'Escape') {
              if (actions.clearSelection()) { e.preventDefault(); e.stopPropagation(); }
            } else if (e.key === 'Enter' && active && !e.repeat) {
              e.preventDefault();
              actions.activate(item);
            }
          }}
          onClick={event => {
            if (tabs && (event.metaKey || event.ctrlKey) && !event.altKey) { event.preventDefault(); tabs.open({ kind: 'home', subject: item }, !event.shiftKey); return; }
            actions.select(s.id, event);
          }}
          onAuxClick={event => { if (event.button === 1 && tabs) { event.preventDefault(); tabs.open({ kind: 'home', subject: item }, true); } }}
          onDoubleClick={event => {
            if (event.shiftKey || event.metaKey || event.ctrlKey) return;
            actions.activate(item);
          }}
        >
          <span className="queue-title-line">
            <span className="queue-title" title={s.title}>{s.title}</span>
            {dense ? <>{labels}{context}</> : stackCount}
          </span>
        </button>
        {s.kind !== 'stack' && <LocalPrBadge url={s.members[0].url} />}
        {/* The actions menu ends every row, whether or not the entry shows a status. */}
        {menu}
        </div>
          <QueueMetadata dense={dense} onChecks={() => actions.openChecks(item)} subject={s} account={account} markers={markers(s.members)} attention={reply ? 'reply' : item.attention}>
            {!dense && <>{labels}{context}</>}
            {s.kind === 'stack' && matching.length < s.members.length && <span className="queue-stack-matches">{matching.length} of {s.members.length} PRs match</span>}
            {s.kind === 'stack' && snoozed.length > 0 && <span className="queue-stack-matches">{snoozed.length} of {s.members.length} PRs snoozed</span>}
          </QueueMetadata>
          {filters.involvement === 'response' && <div className="queue-response-reasons">{s.members.flatMap(member => {
            const response = item.responses?.[member.url];
            if (!response || !needsResponse(response) || !matching.includes(member.url)) return [];
            return [<span key={member.url} className="queue-response-pr">
              {s.kind === 'stack' && <span className="queue-response-source"><PrStateIcon pr={member} size={12} />#{member.number}</span>}
              {response.changesRequested && <button onClick={() => actions.openResponse(focusStackPr(item, member), 'response-review')} aria-label={`Read changes requested on PR #${member.number}: ${member.title}`}><MessageSquare size={14} aria-hidden="true" />Changes requested<ArrowRight size={12} aria-hidden="true" /></button>}
              {response.awaitingReply > 0 && <button onClick={() => actions.openResponse(focusStackPr(item, member), 'response-threads')} title={`${response.unresolvedThreads} unresolved on GitHub`} aria-label={`Reply to ${response.awaitingReply} ${response.awaitingReply === 1 ? 'thread' : 'threads'} on PR #${member.number}: ${member.title}. ${response.unresolvedThreads} unresolved on GitHub.`}>{awaitingReplyLabel(response.awaitingReply)}<ArrowRight size={12} aria-hidden="true" /></button>}
            </span>];
          })}</div>}
          {showSummaries && item.briefing?.summary && <span className="queue-summary">{item.briefing.summary}</span>}
        </div>
      </div>}</EntryActions>
      {expanded && (
        <div id={`members-${s.id}`}>
          {s.members.map((m) => (
            <PrEntryActions key={m.url} {...actions.memberMenu(m)}>{menu => <div className={`queue-member ${readStates[m.url]?.unread.length && !snoozed.includes(m.url) ? 'is-unread' : ''} ${snoozed.includes(m.url) ? 'is-snoozed' : ''}`}>
              <PrStateIcon pr={m} size={17} className="queue-pr-icon" />
              <div className="queue-member-content">
                <div className="queue-member-heading">
                  {dense && <span className="queue-reference"><PrBadge url={m.url} number={m.number} title={m.title} /></span>}
                  <button className="queue-member-title" onClick={event => actions.openMember(item, m, event)}>
                    <span className="truncate">{m.title}</span>
                    {dense && <PrLabels members={[m]} quiet />}
                  </button>
                  {snoozed.includes(m.url) && <span className="queue-member-snoozed" title="Snoozed"><AlarmClock size={12} aria-hidden="true" /><span className="sr-only">Snoozed</span></span>}
                </div>
                <QueueMetadata dense={dense} onChecks={() => actions.openChecks(focusStackPr(item, m))} subject={{ id: m.url, kind: 'pr', title: m.title, members: [m], edges: [], warnings: [] }} account={account} markers={markers([m])}>
                  {!dense && <PrLabels members={[m]} quiet />}
                </QueueMetadata>
              </div>
              <LocalPrBadge url={m.url} />
              {menu}
            </div>}</PrEntryActions>
          ))}
        </div>
      )}
    </div>
  );
});
