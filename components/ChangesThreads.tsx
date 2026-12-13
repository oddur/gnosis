import { useMemo, useRef, useState, type ReactNode } from 'react';
import { CornerDownRight, X } from 'lucide-react';
import { useChangesReviewDrafts } from '../lib/changes-review-drafts';
import { stackFileDiscussions } from '../lib/stack-changes';
import type { PrChanges } from '../lib/pr-changes';
import type { GitHubReviewThread as Thread } from '../lib/review-threads';
import type { usePrDiscussions } from '../lib/use-pr-discussions';
import type { ChangeFileEntry as Entry } from './PrFileInspection';
import { GitHubReviewThread } from './GitHubReviewThread';

type Jump = (entry: Entry, side: 'LEFT' | 'RIGHT', line?: number, start?: number) => void;

function Location({ entry, url, line, side, onClick }: {
  entry: Entry; url: string; line?: number; side: 'LEFT' | 'RIGHT'; onClick: () => void;
}) {
  return (
    <button className="thread-location" title={entry.file.path} onClick={onClick}>
      <CornerDownRight size={14} />
      <span>{entry.file.path.split('/').pop()}</span>
      {line != null && ` · ${side === 'LEFT' ? 'Old ' : ''}L${line}`}
      <small>#{url.split('/').pop()}</small>
    </button>
  );
}

// Subscribe once per source PR. A draft can outlive its revision, so never jump to stale coordinates.
function DraftLinks({ snapshot, entries, account, jump }: {
  snapshot: PrChanges; entries: Entry[]; account: string; jump: Jump;
}) {
  const { drafts } = useChangesReviewDrafts(account, snapshot.url);
  return drafts.map(draft => {
    const entry = entries.find(e => e.snapshot === snapshot && e.file.path === draft.filePath);
    if (!entry || draft.headSha !== snapshot.metadata.headSha || draft.baseSha !== snapshot.metadata.baseSha ||
        draft.baseBranch !== snapshot.metadata.baseBranch) return null;
    return (
      <div className="changes-thread-item" key={draft.id}>
        <Location entry={entry} url={snapshot.url} line={draft.line} side={draft.side}
          onClick={() => jump(entry, draft.side, draft.line, draft.startLine)} />
        <p className="thread-draft"><strong>Draft</strong> {draft.body}</p>
      </div>
    );
  });
}

export function ChangesThreads({ entries, snapshots, selected, discussion, renderThread, account, onJump, onClose, onOpenSource }: {
  entries: Entry[];
  snapshots: PrChanges[];
  selected?: string;
  discussion: ReturnType<typeof usePrDiscussions>;
  renderThread: (thread: Thread, source: PrChanges) => ReactNode;
  account: string;
  onJump: Jump;
  onClose: () => void;
  onOpenSource?: (url: string, path: string) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [unresolved, setUnresolved] = useState(false);
  const { discussions } = discussion;
  const rows = useMemo(() => entries.flatMap(entry => {
    const { snapshot, file } = entry;
    if (snapshot.stackComparison) {
      return stackFileDiscussions(snapshot, file, discussions).threads.map(({ thread, source, inline }) =>
        ({ entry, thread, url: source.metadata.url, inline }));
    }
    const data = discussions[snapshot.url]?.data;
    if (!data) return [];
    return data.threads.filter(t => t.path === file.path || t.path === file.previousPath).map(thread => ({
      entry, thread, url: snapshot.url,
      inline: !thread.isOutdated && thread.line !== null && data.headSha === snapshot.metadata.headSha &&
        (thread.diffSide === 'RIGHT' || data.baseSha === snapshot.metadata.baseSha),
    }));
  }), [entries, discussions]);
  const urls = snapshots.flatMap(s => s.stackComparison?.members.map(m => m.metadata.url) ?? [s.url]);
  const loading = urls.some(url => !discussions[url]);
  const failed = urls.filter(url => discussions[url]?.error);
  const open = rows.filter(row => !row.thread.isResolved);
  const visible = unresolved ? open : rows;
  const jump: Jump = (...args) => {
    if (panel.current && getComputedStyle(panel.current).position === 'absolute') onClose();
    onJump(...args);
  };
  return (
    <aside ref={panel} className="changes-threads" aria-label="Review threads">
      <header>
        <strong>Threads</strong><span>{rows.length}</span>
        <button aria-pressed={unresolved} onClick={() => setUnresolved(!unresolved)}>Unresolved {open.length}</button>
        <button className="workbench-icon" aria-label="Close threads" onClick={onClose}><X size={15} /></button>
      </header>
      <div className="changes-threads-list">
        {failed.map(url => <p role="alert" key={url}>Couldn’t load all comments for #{url.split('/').pop()}.{' '}
          <button onClick={() => void discussion.refresh(url)}>Retry</button></p>)}
        {loading && <p role="status">Loading threads…</p>}
        {visible.map(({ entry, thread, url, inline }) => (
          <div className="changes-thread-item" data-current={selected === entry.key} key={JSON.stringify([entry.key, thread.id])}>
            <Location entry={entry} url={url} side={thread.diffSide} line={inline ? thread.line ?? undefined : undefined}
              onClick={() => jump(entry, thread.diffSide, inline ? thread.line ?? undefined : undefined,
                !thread.startDiffSide || thread.startDiffSide === thread.diffSide ? thread.startLine ?? undefined : undefined)} />
            {entry.snapshot.stackComparison ? <>
              <GitHubReviewThread thread={thread} />
              <button onClick={() => onOpenSource?.(url, thread.path)}>Open PR #{url.split('/').pop()} to reply</button>
            </> : renderThread(thread, entry.snapshot)}
          </div>
        ))}
        {!unresolved && snapshots.map(s => !s.stackComparison && (
          <DraftLinks key={s.url} snapshot={s} account={account} entries={entries} jump={jump} />
        ))}
        {!loading && !failed.length && !visible.length && <p role="status">No {unresolved ? 'unresolved ' : ''}GitHub threads on these files.</p>}
      </div>
    </aside>
  );
}
