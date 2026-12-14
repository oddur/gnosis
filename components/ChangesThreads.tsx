import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, CircleCheck, CornerDownRight, MessageSquare, Pencil, X } from 'lucide-react';
import { readReviewDrafts, reviewDraftVersion, subscribeReviewDrafts } from '../lib/changes-review-drafts';
import { readSessionDraft, useSessionDraft, useSessionDraftId, useSessionScroll } from '../lib/session-drafts';
import type { PrChanges } from '../lib/pr-changes';
import type { GitHubReviewThread as Thread } from '../lib/review-threads';
import type { usePrDiscussions } from '../lib/use-pr-discussions';
import type { ChangeFileEntry as Entry } from './PrFileInspection';
import { DockTabs, useDockAction } from './ReviewDock';
import { draftRows, threadRows, type ThreadRow } from './changes-thread-index';

type Props = {
  open: boolean;
  entries: Entry[];
  snapshots: PrChanges[];
  selected?: string;
  discussion: ReturnType<typeof usePrDiscussions>;
  renderThread: (thread: Thread, source: PrChanges, expanded: boolean) => ReactNode;
  account: string;
  onJump: (entry: Entry, side: 'LEFT' | 'RIGHT', line?: number, start?: number) => void;
  onToggle: (inspecting?: boolean) => void;
  onOpenSource?: (url: string, path: string) => void;
};

function locationLabel(row: ThreadRow) {
  const file = row.entry.file.path.split('/').pop() ?? row.entry.file.path;
  if (row.line == null) return row.thread?.isOutdated || row.thread?.line != null ? file + ' · Earlier revision' : file;
  const lines = row.start && row.start !== row.line ? `${row.start}–${row.line}` : row.line;
  return `${file} · ${row.side === 'LEFT' ? 'Old ' : ''}L${lines}`;
}

export function ChangesThreads(props: Props) {
  const { open, entries, discussion, onToggle, selected } = props;
  const rows = useMemo(() => threadRows(entries, discussion.discussions), [entries, discussion.discussions]);
  const unresolved = useMemo(() => rows.filter(row => !row.thread?.isResolved), [rows]);
  const [onlyOpen, setOnlyOpen] = useSessionDraft('threads-unresolved', false);
  const [picked, setPicked] = useSessionDraft<string | undefined>('threads-selection', undefined);
  const scope = useSessionDraftId('');
  const replyId = (row: ThreadRow) => `${scope}thread-reply:${row.thread?.id}`;
  const hasReply = (row: ThreadRow) => {
    const draft = readSessionDraft(replyId(row));
    return typeof draft === 'string' && !!draft.trim();
  };
  const draft = !open && rows.find(hasReply);
  useDockAction('threads', true, onToggle, { count: unresolved.length, draftId: draft ? replyId(draft) : undefined });

  // Keep the index selection and filter here when the conversation yields to Chat or Review.
  const version = useSyncExternalStore(subscribeReviewDrafts, reviewDraftVersion);
  const all = useMemo(
    () => open ? rows.concat(draftRows(entries, url => readReviewDrafts(props.account, url))) : rows,
    [open, rows, entries, props.account, version]
  );
  const visible = onlyOpen ? unresolved : all;
  const current = visible.find(row => row.key === picked) ?? visible.find(row => row.entry.key === selected) ?? visible.at(0);
  const panel = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const index = useSessionScroll(`threads-index:${onlyOpen}`);
  const detail = useSessionScroll(`thread:${current?.key ?? 'empty'}`);
  const active = useRef<HTMLButtonElement>(null);
  const lastShown = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (open) close.current?.focus({ preventScroll: true });
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !current) return;
    if (!picked) setPicked(current.key);
    // Reopening the same list restores its scroll, even when the selection is offscreen.
    const shown = `${onlyOpen}:${current.key}`;
    if (lastShown.current !== shown) active.current?.scrollIntoView({ block: 'nearest' });
    lastShown.current = shown;
  }, [open, current?.key, onlyOpen]);
  if (!open) return null;

  const urls = props.snapshots.flatMap(s => s.stackComparison?.members.map(m => m.metadata.url) ?? [s.url]);
  const loading = urls.some(url => !discussion.discussions[url]?.data && !discussion.discussions[url]?.error);
  const failed = urls.filter(url => discussion.discussions[url]?.error);
  function jump(row: ThreadRow, inspect = false) {
    setPicked(row.key);
    if (inspect && panel.current && getComputedStyle(panel.current).position === 'absolute') onToggle(true);
    props.onJump(row.entry, row.side, row.line, row.start);
  }
  function filter(unresolvedOnly: boolean) {
    setOnlyOpen(unresolvedOnly);
    if (unresolvedOnly && current && !unresolved.includes(current) && unresolved.length) jump(unresolved[0]);
  }
  function step(direction: number) {
    if (!current) return;
    jump(visible[(visible.indexOf(current) + direction + visible.length) % visible.length]);
  }
  return (
    <aside ref={panel} className="changes-threads" aria-label="Review threads">
      <header>
        <DockTabs current="threads" fallback={<strong>Threads</strong>} />
        <button ref={close} className="workbench-icon" aria-label="Close threads" onClick={() => onToggle()}><X size={15} /></button>
      </header>
      <div className="thread-filters">
        <button aria-pressed={!onlyOpen} onClick={() => filter(false)}>All <span>{all.length}</span></button>
        <button aria-pressed={onlyOpen} onClick={() => filter(true)}>Unresolved <span>{unresolved.length}</span></button>
        <button aria-label="Previous thread" disabled={visible.length < 2} onClick={() => step(-1)}><ChevronUp size={15} /></button>
        <button aria-label="Next thread" disabled={visible.length < 2} onClick={() => step(1)}><ChevronDown size={15} /></button>
      </div>
      {(loading || !!failed.length) && <div className="thread-notices">
        {failed.map(url => <p role="alert" key={url}>Couldn’t load all comments for #{url.split('/').pop()}.{' '}
          <button onClick={() => void discussion.refresh(url)}>Retry</button></p>)}
        {loading && <p role="status">Loading threads…</p>}
      </div>}
      {current ? <>
        <div className="thread-index" role="group" aria-label="Thread index" {...index}>
          {visible.map(row => {
            const Icon = row.draft ? Pencil : row.thread.isResolved ? CircleCheck : MessageSquare;
            const label = row.draft ? 'Draft' : row.thread.isResolved ? 'Resolved' : 'Unresolved';
            return (
              <button key={row.key} ref={row === current ? active : undefined} aria-current={row === current || undefined}
                title={row.entry.file.path} onClick={() => jump(row)}>
                <Icon size={13} aria-label={label} />
                <strong>{locationLabel(row)}</strong>
                <span>{props.snapshots.length > 1 || row.entry.snapshot.stackComparison ? `#${row.url.split('/').pop()} · ` : ''}
                  {row.draft ? 'Draft' : row.thread.comments[0]?.author?.login ?? 'GitHub'}
                  {row.thread && row !== current && hasReply(row) && ' · Draft'}
                </span>
                <small>{row.preview}</small>
              </button>
            );
          })}
        </div>
        <div className="changes-threads-list" key={current.key} {...detail}>
          <div className="changes-thread-item">
            <button className="thread-location" title={current.entry.file.path} onClick={() => jump(current, true)}>
              <CornerDownRight size={14} /><span>{locationLabel(current)}</span><small>#{current.url.split('/').pop()}</small>
            </button>
            {current.draft ? (
              <p className="thread-draft"><strong>Draft</strong> {current.draft.body}</p>
            ) : <>
              {props.renderThread(current.thread, current.entry.snapshot, true)}
              {current.entry.snapshot.stackComparison && props.onOpenSource && (
                <button onClick={() => props.onOpenSource?.(current.url, current.thread.path)}>Open PR #{current.url.split('/').pop()} to reply</button>
              )}
            </>}
          </div>
        </div>
      </> : !loading && !failed.length && <div className="changes-threads-list">
        <p role="status">No {onlyOpen ? 'unresolved ' : ''}GitHub threads on these files.{' '}
          {onlyOpen && <button onClick={() => filter(false)}>Show all</button>}
        </p>
      </div>}
    </aside>
  );
}
