import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import {
  AlarmClock, ChevronDown, ChevronRight, CircleCheck, CircleHelp, ExternalLink, FoldVertical,
  FolderGit2, Layers, MessageSquare, Rows2, Search, Undo2, UnfoldVertical, VolumeX, X,
} from 'lucide-react';
import { Popover } from 'radix-ui';
import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { hiddenFilter, hiddenList, mutedFilters, snoozedFilters, type HiddenFilter, type HiddenGroup, type HiddenPr } from '../lib/hidden-prs';
import { MUTE_BATCH_LIMIT } from '../lib/muted-prs';
import { snoozeDeadline, wakesLine, type SnoozedPr } from '../lib/snooze';
import { openSnoozePicker } from '../lib/snooze-picker';
import { useVirtualizerSettled } from '../lib/test-settled';
import { useKeyboardShortcuts } from '../lib/use-keyboard-shortcuts';
import { linkDestination, tabLink } from '../lib/workspace-links';
import { prTarget } from '../lib/deep-link';
import type { WorkbenchQueue } from '../lib/workbench';
import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import { timeAgo } from '../lib/utils';
import { EntryActions, type EntryActionGroups } from './EntryActions';
import { PrBadge, RepositoryBadge } from './EntityBadge';
import { GitHubAuthor } from './GitHubAuthor';
import { PrStateIcon } from './PrStateIcon';
import { SearchableSelect } from './SearchableSelect';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from './ui/dialog';

interface Props {
  kind: 'muted' | 'snoozed';
  entries: readonly HiddenPr[];
  now: number;
  busy: boolean;
  error?: string;
  onRestore: (urls: string[]) => void;
  onMute?: (urls: string[]) => void;
  /** The queue, so a PR that is part of a stack opens in its stack, as from the Overview. */
  queue?: Pick<WorkbenchQueue, 'items' | 'starredItems' | 'stacks'>;
}

function Wake({ entry, busy, now, change, count }: { count: number; entry: SnoozedPr; busy: boolean; now: number; change: () => void }) {
  const hint = wakesLine(entry, now) + (count > 1 ? `. Changing this snooze affects all ${count} PRs in the stack.` : '');
  const date = new Date(snoozeDeadline(entry));
  const Icon = entry.until !== undefined ? AlarmClock : hiddenFilter(entry) === 'On checks' ? CircleCheck : MessageSquare;
  const label = entry.until !== undefined ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : `By ${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
  return <button className="hidden-pr-wake" disabled={busy} title={hint} aria-label={`Change snooze for PR #${entry.member.number}`}
    aria-description={hint} onClick={change}>
    <Icon size={14} /><span>{label}</span><ChevronDown size={13} />
  </button>;
}

type Line = { group: HiddenGroup } | { entry: HiddenPr };
const keyOf = (line: Line) => 'group' in line ? 'group:' + line.group.key : line.entry.member.url;

export function HiddenPrs({ kind, entries, busy, error, now, onRestore, onMute, queue }: Props) {
  const snoozed = kind === 'snoozed';
  // A title's click and Cmd-click toggle its selection; middle-click still opens the PR in a new tab.
  const tabs = useWorkspaceNavigation();
  const middleClick = (url: string) => {
    const target = prTarget(url);
    return tabLink(tabs, target && (() => linkDestination(target, queue ?? { items: [] }))).onAuxClickCapture;
  };
  const restore = snoozed ? 'Unsnooze' : 'Unmute';
  const title = snoozed ? 'Snoozed' : 'Muted PRs';
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<HiddenFilter>('All');
  const [repo, setRepo] = useState('all');
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [checked, setChecked] = useState(new Set<string>());
  const [confirm, setConfirm] = useState<Set<string>>();
  const { groups, stacks, counts, repositories } = useMemo(() =>
    hiddenList(entries, filter, repo, query, now), [entries, filter, repo, query, now]);
  const { lines, headings } = useMemo(() => {
    const lines: Line[] = [], headings: number[] = [];
    for (const group of groups) {
      headings.push(lines.length);
      lines.push({ group });
      if (!collapsed.has(group.key)) for (const entry of group.entries) lines.push({ entry });
    }
    return { lines, headings: headings.reverse() };
  }, [groups, collapsed]);
  const allCollapsed = groups.length > 0 && groups.every(group => collapsed.has(group.key));
  const selected = entries.filter(entry => checked.has(entry.member.url));
  const targets = confirm ? entries.filter(entry => confirm.has(entry.member.url)) : [];
  const visibleTargets = confirm
    ? groups.reduce((count, group) => count + group.entries.filter(entry => confirm.has(entry.member.url)).length, 0)
    : 0;
  function askRestore(all: boolean) {
    setConfirm(new Set((all ? entries : selected).map(entry => entry.member.url)));
  }
  const tooMany = !snoozed && selected.length > MUTE_BATCH_LIMIT;

  // Keep the current group above its rows as the list scrolls. A large mute
  // archive should only mount badges and context menus for the visible PRs.
  const virtual = lines.length > 40;
  const sticky = useRef(-1);
  const list = useVirtualizer({
    enabled: virtual,
    getScrollElement: () => scroll.current,
    count: lines.length,
    getItemKey: index => keyOf(lines[index]),
    estimateSize: index => 'group' in lines[index] ? 35 : 58,
    overscan: 6,
    rangeExtractor: range => {
      sticky.current = headings.find(index => index <= range.startIndex) ?? 0;
      return [...new Set([sticky.current, ...defaultRangeExtractor(range)])].sort((a, b) => a - b);
    },
  });
  useVirtualizerSettled('hidden-prs', list, virtual);

  const pendingFocus = useRef<number | null>(null);
  const focusRow = (index: number) => {
    const button = scroll.current?.querySelector<HTMLButtonElement>(`[data-index="${index}"] .hidden-pr-title`);
    if (button && !button.disabled) {
      button.focus({ preventScroll: true });
      button.closest('.hidden-pr-row')?.scrollIntoView({ block: 'nearest' });
      pendingFocus.current = null;
    } else if (virtual) {
      pendingFocus.current = index;
      list.scrollToIndex(index, { align: 'auto' });
    }
  };
  const move = (step: number) => {
    const row = document.activeElement?.closest<HTMLElement>('.hidden-pr-row');
    let index = row && scroll.current?.contains(row) ? Number(row.dataset.index) : step > 0 ? -1 : lines.length;
    do { index += step; } while (lines[index] && 'group' in lines[index]);
    if (!lines[index]) return false;
    focusRow(index);
  };
  useKeyboardShortcuts({
    '/': () => search.current?.focus(),
    ArrowDown: () => move(1), j: () => move(1),
    ArrowUp: () => move(-1), k: () => move(-1),
    Escape: () => {
      if (checked.size) setChecked(new Set());
      else if (query) { setQuery(''); resetList(); }
      else return false;
    },
  }, { scope: root, enabled: !busy, checkboxes: true });

  const previous = useRef(entries);
  useLayoutEffect(() => {
    if (previous.current !== entries) {
      const remaining = new Set(entries.map(e => e.member.url));
      if (checked.size && [...checked].some(url => !remaining.has(url))) {
        setChecked(new Set([...checked].filter(url => remaining.has(url))));
      }
      if (confirm && !targets.length) setConfirm(undefined);
      if (!entries.length && previous.current.length) {
        setQuery(''); setFilter('All'); setRepo('all'); setCollapsed(new Set());
      }
      previous.current = entries;
    }
    if (busy || pendingFocus.current === null) return;
    const start = pendingFocus.current;
    let index = lines.findIndex((line, i) => i >= start && 'entry' in line);
    if (index < 0) {
      index = lines.length - 1;
      while (index >= 0 && 'group' in lines[index]) index--;
    }
    if (index >= 0) focusRow(index);
    else { pendingFocus.current = null; heading.current?.focus(); }
  });

  function resetList() {
    setChecked(new Set());
    setCollapsed(new Set());
    scroll.current?.scrollTo(0, 0);
  }
  function toggle(url: string) {
    setChecked(current => {
      const next = new Set(current);
      if (next.has(url)) next.delete(url); else next.add(url);
      return next;
    });
  }
  function render(index: number, style?: CSSProperties) {
    const line = lines[index];
    if ('group' in line) {
      const group = line.group;
      return <li key={keyOf(line)} className="queue-group-heading hidden-pr-heading" style={style} data-index={index}
        ref={virtual ? list.measureElement : undefined}>
        <button className="queue-group-toggle" aria-expanded={!collapsed.has(group.key)} onClick={() => {
          const next = new Set(collapsed);
          if (next.has(group.key)) next.delete(group.key); else next.add(group.key);
          setCollapsed(next);
        }}>
          <ChevronRight size={14} />{!snoozed && <FolderGit2 size={14} />}<span>{group.label}</span>
          <span className="queue-view-count">{group.entries.length}</span>
        </button>
      </li>;
    }
    const { entry } = line;
    const { member } = entry;
    const asleep = 'group' in entry;
    const stack = asleep ? stacks.get(entry.group) ?? [entry] : [];
    const change = () => openSnoozePicker({ groups: [stack.map(({ member }) => ({ ...member, requestedReviewers: [] }))] });
    const restoreOne = () => { pendingFocus.current = index; onRestore([member.url]); };
    const actions: EntryActionGroups = [
      [{ label: 'Open on GitHub', icon: <ExternalLink size={15} />, run: () => window.electronAPI.openExternal(member.url) }],
      [],
    ];
    if (asleep) {
      actions[1].push({ label: stack.length > 1 ? `Change snooze for ${stack.length} PRs…` : 'Change snooze…',
        disabled: busy, dismissBeforeRun: true, icon: <AlarmClock size={15} />, run: change });
      if (onMute) actions[1].push({ label: 'Mute instead', disabled: busy, icon: <VolumeX size={15} />,
        run: () => { pendingFocus.current = index; onMute([member.url]); } });
    }
    actions[1].push({ label: restore, icon: <Undo2 size={15} />, disabled: busy, run: restoreOne });
    const name = `${member.repo} #${member.number}`;
    const selected = checked.has(member.url);
    return <li key={member.url} style={style} data-index={index} ref={virtual ? list.measureElement : undefined}
      className="hidden-pr-row" data-selected={selected}>
      <EntryActions label={`Actions for ${name}`} groups={actions} description={asleep ? wakesLine(entry, now) : member.title}>
        {menu => <div className="hidden-pr-content">
          <input type="checkbox" aria-label={`Select ${name}`} checked={selected} disabled={busy} onChange={() => toggle(member.url)} />
          <PrStateIcon pr={member} size={15} />
          <div className="hidden-pr-copy">
            <button type="button" className="hidden-pr-title" aria-pressed={selected} onAuxClickCapture={middleClick(member.url)} title={member.title}
              disabled={busy} onClick={() => toggle(member.url)}>{member.title}</button>
            <div className="queue-meta">
              {asleep && <RepositoryBadge repo={member.repo} />}
              <PrBadge url={member.url} number={member.number} title={member.title} />
              <GitHubAuthor login={member.author} />
              {!asleep && <span>· {hiddenFilter(entry)}</span>}
              {stack.length > 1 && <span className="hidden-pr-stack" title={`Changing the snooze affects all ${stack.length} PRs in the stack`}>
                <Layers size={13} /> {stack.length}<span> in stack</span>
              </span>}
            </div>
          </div>
          {asleep ? <Wake count={stack.length} entry={entry} busy={busy} now={now} change={change} /> :
            <time dateTime={entry.mutedAt} title={new Date(entry.mutedAt).toLocaleString()}><span>Muted </span>{timeAgo(entry.mutedAt)}</time>}
          <button className={`hidden-pr-restore ${kind}-pr-restore`} disabled={busy} title={restore}
            aria-label={`${restore} PR #${member.number}`} onClick={restoreOne}><Undo2 size={14} /><span>{restore}</span></button>
          {menu}
        </div>}
      </EntryActions>
    </li>;
  }
  return <section ref={root} className={`muted-prs ${snoozed ? 'snoozed-prs' : ''}`} aria-labelledby={id}>
    <header>
      <div className="hidden-pr-top">
        <h1 id={id} ref={heading} tabIndex={-1}>{title} <span>{entries.length}</span></h1>
        <Popover.Root>
          <Popover.Trigger className="workbench-icon" aria-label={`About ${title}`}><CircleHelp size={15} /></Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="hidden-pr-help" sideOffset={6} collisionPadding={12}>
              {snoozed ? 'Snoozed PRs leave your queue, counts, menu bar and notifications. Gnosis keeps watching them. A review or review request can bring them back early. Changing a stack’s snooze affects the whole stack.'
                : 'Muted PRs are hidden from the queue, Starred, saved reviews and search. Automatic briefings pause. Unmuting restores stars and explanations. Mutes are saved on this computer for your GitHub account.'}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        {selected.length ? <div className="hidden-pr-actions">
          <span role="status">{selected.length} selected</span>
          <Button variant="outline" size="sm" disabled={busy || tooMany} onClick={() => askRestore(false)}>{restore} selected</Button>
          <button className="workbench-icon" aria-label="Clear selection" onClick={() => setChecked(new Set())}><X size={15} /></button>
        </div> : snoozed && entries.length > 1 && <Button className="ml-auto" size="sm" variant="ghost" disabled={busy} onClick={() => askRestore(true)}>Unsnooze all</Button>}
      </div>
      {!!entries.length && <div className="queue-views" role="group" aria-label={`${title} filters`}>
        {(snoozed ? snoozedFilters : mutedFilters).map(f => <button key={f} className="queue-view" aria-pressed={filter === f}
          onClick={() => { setFilter(f); resetList(); }}>{f}<span className="queue-view-count">{counts.get(f) ?? 0}</span></button>)}
      </div>}
    </header>
    {(error || tooMany) && <p role="alert" className="muted-prs-error">{error || `Select at most ${MUTE_BATCH_LIMIT} PRs to unmute at once.`}</p>}
    {!!entries.length && <div className="queue-filters queue-list-filters">
      <label className="queue-search">
        <Search size={15} />
        <input ref={search} aria-label={`Search ${kind} PRs`} placeholder={`Find a ${kind} PR…`} value={query}
          onChange={event => { setQuery(event.target.value); resetList(); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') { setQuery(''); resetList(); search.current?.blur(); }
            if (!busy && (event.key === 'ArrowDown' || event.key === 'Enter')) { event.preventDefault(); move(1); }
          }} />
        {!query && <kbd>/</kbd>}
      </label>
      <SearchableSelect label={`Filter ${kind} repository`} repositoryOptions value={repo}
        options={[{ value: 'all', label: 'All repositories' }, ...repositories.map(value => ({ value, label: value }))]}
        onValueChange={value => { setRepo(value); resetList(); }} />
      <span className="hidden-pr-group-by"><Rows2 size={14} />By {snoozed ? 'wake condition' : 'repository'}</span>
      <button className="workbench-icon" disabled={!groups.length} title={allCollapsed ? 'Expand all groups' : 'Collapse all groups'}
        aria-label={allCollapsed ? 'Expand all groups' : 'Collapse all groups'}
        onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(groups.map(g => g.key)))}>
        {allCollapsed ? <UnfoldVertical size={15} /> : <FoldVertical size={15} />}
      </button>
    </div>}
    <div ref={scroll} className="hidden-pr-scroll">
      {groups.length ? (
        <ul className={`muted-pr-list ${snoozed ? 'snoozed-pr-list' : ''}`} style={virtual ? { height: list.getTotalSize() } : undefined}>
          {virtual ? list.getVirtualItems().map(item => render(item.index, item.index === sticky.current ? undefined :
            { position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${item.start}px)` })) :
            lines.map((_, index) => render(index))}
        </ul>
      ) : <div className="queue-empty">
        {snoozed ? <AlarmClock size={24} /> : <VolumeX size={24} />}
        <h2>{entries.length ? 'No matching' : 'No'} {kind} PRs</h2>
        {entries.length ? <Button variant="outline" size="sm" onClick={() => {
          setRepo('all'); setQuery(''); setFilter('All'); resetList();
        }}>Clear filters</Button> : <p>{snoozed ? 'Press Z on a PR to snooze it until a time or event you choose.'
          : 'Choose Mute from the actions menu on a PR or stack to hide it and pause automatic briefings.'}</p>}
      </div>}
    </div>
    <Dialog open={!!confirm && !!targets.length} onOpenChange={open => { if (!open) setConfirm(undefined); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogTitle>{restore} {targets.length} {targets.length === 1 ? 'PR' : 'PRs'}?</DialogTitle>
        <DialogDescription>
          {visibleTargets < targets.length && 'This includes PRs hidden by your current filters. '}
          {snoozed
            ? targets.length === 1 ? 'This PR will return to the queue now.' : 'These PRs will return to the queue now.'
            : 'Any saved explanations and stars will be visible again.'}
        </DialogDescription>
        <DialogFooter>
          <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
          <Button disabled={busy || !targets.length} onClick={() => {
            setConfirm(undefined);
            pendingFocus.current = 0;
            onRestore(targets.map(entry => entry.member.url));
          }}>{restore} {targets.length}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}
