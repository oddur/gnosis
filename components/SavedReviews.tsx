import { memo, useEffect, useMemo, useReducer, useState } from 'react';
import { ArrowUpRight, BookOpen, ChevronDown, ChevronRight, FileDiff, GitCompareArrows, History, PanelRightClose, Star } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { loadExplanation } from '../lib/explanation-workspace';
import { isLocalUrl } from '../lib/local-url';
import { canRead, savedRepositories, type SavedGroup } from '../lib/saved-library';
import { lastReadVersion } from '../lib/use-since-read';
import { sectionStableId } from '../lib/section-ids';
import { explanationUpdateBadge, readSections, reuseChain, sectionBadge, sinceRead, sinceReadStrip } from '../lib/since-read';
import type { ReviewGuide, ReviewHistoryEntry } from '../lib/types';
import { timeAgo } from '../lib/utils';
import { useWorkspaceNavigation } from '../lib/workspace-navigation';
import { EntryActions, type EntryActionGroups } from './EntryActions';
import { PrBadge } from './EntityBadge';
import { GitHubAuthor } from './GitHubAuthor';
import { LazyMarkdown } from './LazyMarkdown';
import { SubjectIcon } from './SubjectIcon';
import { Button } from './ui/button';

export interface SavedRowActions {
  open: (entry: ReviewHistoryEntry, slideId?: string) => void;
  select: (entry: ReviewHistoryEntry) => void;
  retry: (entry: ReviewHistoryEntry) => void;
  star: (entry: ReviewHistoryEntry, value: boolean) => void;
  menuGroups: (entry: ReviewHistoryEntry) => EntryActionGroups;
}

function SavedIcon({ entry }: { entry: ReviewHistoryEntry }) {
  const subject = entry.snapshot?.subject;
  if (isLocalUrl(entry.prUrl)) return <FileDiff size={16} />;
  return subject?.kind === 'stack' ? <SubjectIcon kind="stack" /> :
    <SubjectIcon kind="pr" pr={subject?.members[0] ?? { url: entry.prUrl, state: entry.prState }} />;
}

function SavedStar({ entry, starred, actions }: { entry: ReviewHistoryEntry; starred: boolean; actions: SavedRowActions }) {
  const enabled = !!entry.snapshot?.subject.members.length && !isLocalUrl(entry.prUrl);
  const title = (starred ? 'Unstar' : 'Star') + (entry.snapshot?.subject.kind === 'stack' ? ' PRs in stack' : ' pull request');
  if (!enabled) return <span className="saved-star">{starred && <Star aria-label="Starred" size={14} fill="currentColor" />}</span>;
  return <button className="workbench-icon saved-star" aria-label={title} title={title} aria-pressed={starred}
    onClick={() => actions.star(entry, !starred)}><Star size={15} fill={starred ? 'currentColor' : 'none'} /></button>;
}

function Reference({ entry }: { entry: ReviewHistoryEntry }) {
  const repo = savedRepositories(entry).join(', ');
  return <><span className="saved-repo" title={repo}>{repo || (isLocalUrl(entry.prUrl) ? 'Local diff' : 'Review')}</span>
    {!isLocalUrl(entry.prUrl) && <PrBadge url={entry.prUrl} title={entry.prTitle} />}</>;
}

export const SavedRow = memo(function SavedRow({ group, entry, selected, actions }: {
  group: SavedGroup;
  entry: ReviewHistoryEntry;
  selected: boolean;
  menuKey: string;
  actions: SavedRowActions;
}) {
  const tabs = useWorkspaceNavigation();
  const [, refreshMenu] = useReducer((count: number) => count + 1, 0);
  const { head, versions, filters, updated } = group;
  const subject = entry.snapshot?.subject;
  const status = entry.status === 'failed' ? 'Failed' : entry.status === 'generating' ? 'Generating…'
    : entry === head && updated ? explanationUpdateBadge(updated)
    : subject?.kind === 'stack' ? `${subject.members.length} PRs`
    : entry.prState === 'merged' ? 'Merged' : entry.prState === 'closed' ? 'Closed' : '';
  return <EntryActions label={`Actions for ${entry.prTitle}`} groups={actions.menuGroups(entry)} onBeforeOpen={refreshMenu}>
    {menu => <div className="saved-row" data-queue-id={head.id} data-selected={selected}
      onClick={e => { if (!(e.target as Element).closest('button,a')) actions.select(entry); }}>
      <SavedIcon entry={entry} />
      <div className="queue-row-content">
        <button className="queue-row-main" aria-pressed={selected} title={entry.prTitle}
          onClick={e => {
            if (tabs && canRead(entry) && (e.metaKey || e.ctrlKey)) tabs.open({ kind: 'review', reviewId: entry.id }, !e.shiftKey);
            else if (e.detail === 2 && canRead(entry)) actions.open(entry);
            else actions.select(entry);
          }}
          onAuxClick={e => {
            if (e.button === 1 && tabs && canRead(entry)) {
              e.preventDefault();
              tabs.open({ kind: 'review', reviewId: entry.id }, true);
            }
          }}>
          <span className="queue-title">{entry.prTitle}</span>
        </button>
        <span className="queue-meta"><Reference entry={entry} />
          {entry.author && !isLocalUrl(entry.prUrl) && <GitHubAuthor login={entry.author} />}
          {entry.imported && <span>Imported</span>}
          {versions.length > 1 && <span>· {versions.length} versions</span>}
        </span>
      </div>
      <span className="saved-status" data-status={updated && entry === head ? 'updated' : entry.status} title={entry.error || status}>{status}</span>
      <time dateTime={entry.savedAt} title={new Date(entry.savedAt).toLocaleString()}>{timeAgo(entry.savedAt)}</time>
      <SavedStar entry={entry} starred={filters.has('Starred')} actions={actions} />
      {menu}
    </div>}
  </EntryActions>;
});

// Preview reads never mark an explanation opened. Only load the previous file
// when comparing, and ignore late reads after a selection change.
function useGuide(id?: string) {
  const [result, setResult] = useState<{ id: string; guide?: ReviewGuide; failed?: boolean }>();
  useEffect(() => {
    if (!id) return;
    let active = true;
    void loadExplanation(id).then(guide => {
      if (active) setResult({ id, guide });
    }, () => { if (active) setResult({ id, failed: true }); });
    return () => { active = false; };
  }, [id]);
  return result?.id === id ? result : undefined;
}

function Outline({ entry, group, guide, actions }: {
  entry: ReviewHistoryEntry; group: SavedGroup; guide: ReviewGuide; actions: SavedRowActions;
}) {
  const [compare, setCompare] = useState(false);
  const older = group.versions.slice(group.versions.indexOf(entry) + 1).filter(canRead);
  const lastRead = older.find(v => v.id === group.opened);
  const previous = lastRead ?? older.find(v => v.id === entry.reuse?.from) ?? older[0];
  const baseline = useGuide(compare ? previous?.id : undefined);
  const before = baseline?.guide;
  const changes = useMemo(() => {
    const baseline = before && previous ? { reviewId: previous.id, sections: readSections(before.slides) }
      : group.updated && entry === group.head ? lastReadVersion(group.subjectKey) : undefined;
    if (!baseline) return;
    const chain = reuseChain(entry.id, baseline.reviewId, id => id === entry.id ? guide.reuse?.from ?? entry.reuse?.from :
      group.versions.find(version => version.id === id)?.reuse?.from);
    return sinceRead({ reviewId: entry.id, sections: readSections(guide.slides) },
      baseline, chain);
  }, [before, previous, guide, group, entry]);
  const counts = changes && sinceReadStrip(changes);
  const update = entry === group.head && group.updated;
  return <>
    <div className="saved-outline-head">
      <strong>{update ? explanationUpdateBadge(update) : 'Sections'}</strong>
      {previous && <button aria-pressed={compare} onClick={() => setCompare(!compare)}>
        <GitCompareArrows size={14} />{compare ? 'Hide comparison' : 'Compare'}
      </button>}
    </div>
    {compare && previous && <div className="saved-comparison" role="status">
      {baseline?.failed ? 'Could not load the earlier explanation.' : !before ? 'Loading earlier explanation…' : <>
        {lastRead ? 'Since you read' : 'Compared with'} · {new Date(previous.savedAt).toLocaleString()}
        <p>{counts?.counts.join(' · ') || 'Explanation rewritten'}</p>
        {counts?.removed && <p>Removed · {counts.removed.titles.join(', ')}</p>}
        {changes?.kind === 'rewritten' && <details>
          <summary>Previous explanation</summary>
          {before.slides.map(slide => <div key={slide.id}><strong>{slide.title}</strong>
            <LazyMarkdown>{slide.narrative}</LazyMarkdown></div>)}
        </details>}
      </>}
    </div>}
    {guide.slides.map((slide, i) => {
      const id = sectionStableId(slide);
      const badge = changes?.kind === 'rewritten' ? 'rewritten' : sectionBadge(changes, id);
      const replaced = changes?.kind === 'sections' ? changes.replaces?.get(id) ?? id : undefined;
      const prior = badge && replaced ? before?.slides.find(s => sectionStableId(s) === replaced) : undefined;
      return <div key={id} className="saved-topic">
        <button onClick={() => actions.open(entry, slide.id)}>
          <code>{String(i + 1).padStart(2, '0')}</code><span>{slide.title}</span>
          {badge && <small>{badge === 'new' ? 'New' : 'Rewritten'}</small>}<ChevronRight size={14} />
        </button>
        {compare && before && badge && <div className="saved-narratives">
          {prior && <><strong>Before</strong><LazyMarkdown>{prior.narrative}</LazyMarkdown></>}
          <strong>Now</strong><LazyMarkdown>{slide.narrative}</LazyMarkdown>
        </div>}
      </div>;
    })}
  </>;
}

export function SavedPreview({ entry, group, actions, close, choose }: {
  entry: ReviewHistoryEntry; group: SavedGroup; actions: SavedRowActions; close: () => void; choose: (entry: ReviewHistoryEntry) => void;
}) {
  const tabs = useWorkspaceNavigation();
  const result = useGuide(canRead(entry) ? entry.id : undefined);
  const guide = result?.guide;
  const sha = entry.prHeadSha ?? guide?.headSha;
  const count = guide?.slides.length ?? entry.sections;
  const summary = guide?.summary || entry.summary;
  return <aside className="saved-preview" aria-label="Saved review preview" data-version={entry.id}>
    <div className="saved-preview-head">
      <button className="workbench-icon" aria-label="Close preview" title="Close preview" onClick={close}><PanelRightClose size={16} /></button>
      <SavedIcon entry={entry} /><Reference entry={entry} />
      <SavedStar entry={entry} starred={group.filters.has('Starred')} actions={actions} />
      <EntryActions label="Saved version actions" groups={actions.menuGroups(entry)} />
    </div>
    <div className="saved-paper">
      <div className="saved-stamp">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger disabled={group.versions.length < 2} aria-label="Saved versions" title={new Date(entry.savedAt).toLocaleString()}>
            <History size={14} />{entry === group.head ? 'Latest saved' : 'Earlier version'} · {timeAgo(entry.savedAt)}
            {group.versions.length > 1 && <ChevronDown size={14} />}
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="saved-versions" sideOffset={5} collisionPadding={10} align="start">
              {group.versions.map(v => <DropdownMenu.Item key={v.id} data-current={v === entry} onSelect={() => choose(v)}>
                {new Date(v.savedAt).toLocaleString()} <code>{v.prHeadSha?.slice(0, 7)}</code>
                {!canRead(v) && v.status}{v === entry && ' ✓'}
              </DropdownMenu.Item>)}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {sha && <code title={sha}>{sha.slice(0, 7)}</code>}
      </div>
      <h2>{entry.prTitle}</h2>
      <p className="saved-byline">{[entry.author, entry.imported && 'Imported', count != null && `${count} section${count === 1 ? '' : 's'}`,
        entry.prState === 'merged' && 'Merged', entry.prState === 'closed' && 'Closed'].filter(Boolean).join(' · ')}</p>
      {entry.status === 'failed' ? <div role="alert" className="saved-problem">
        <p>{entry.error || 'Generation failed'}</p><Button variant="outline" size="sm" onClick={() => actions.retry(entry)}>Retry</Button>
      </div> : entry.status === 'generating' ? <p role="status">Generating explanation…</p> : <>
        {summary && <LazyMarkdown className="saved-summary">{summary}</LazyMarkdown>}
        {guide ? <Outline entry={entry} guide={guide} group={group} actions={actions} /> :
          <p role="status">{result?.failed ? 'Preview unavailable. Try opening the saved explanation.' : 'Loading sections…'}</p>}
      </>}
    </div>
    {canRead(entry) && <footer>
      <Button size="sm" onClick={() => actions.open(entry)}><BookOpen size={15} />Open explanation</Button>
      {tabs && <button className="workbench-icon" aria-label="Open in new tab" title="Open in new tab"
        onClick={() => tabs.open({ kind: 'review', reviewId: entry.id })}><ArrowUpRight size={16} /></button>}
      <span>↑ ↓ Select &nbsp; ↵ Open</span>
    </footer>}
  </aside>;
}
