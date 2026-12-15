import { useCallback, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, ChevronRight, ExternalLink, GitCompareArrows, GitMerge } from 'lucide-react';
import type { PrChanges } from '../lib/pr-changes';
import { splitMessage } from '../lib/local-commits';
import type { CommitSelection, PrCommit, PrCommits } from '../lib/pr-commits';
import { timeAgo } from '../lib/utils';
import { CommitBadge, PrBadge, RepositoryBadge } from './EntityBadge';
import { GitHubAuthor } from './GitHubAuthor';
import { Button } from './ui/button';

type TimelineMark = 'single' | 'newest' | 'oldest' | 'middle';
const short = (sha: string) => sha.slice(0, 7);
const subject = (commit: PrCommit) => splitMessage(commit.message).title || short(commit.sha);

/** PrChangesView remounts on each comparison. Restore the timeline on DOM attachment, before paint. */
export function useCommitList(position: { scroll?: number }) {
  const commitListNode = useRef<HTMLDivElement>(null);
  const focusedCommit = useRef<string | undefined>(undefined);
  return useCallback(
    (node: HTMLDivElement | null) => {
      const previous = commitListNode.current;
      if (previous && previous !== node) {
        position.scroll = previous.scrollTop;
        const active = document.activeElement;
        focusedCommit.current =
          active instanceof HTMLElement && previous.contains(active) ? active.dataset.commitId : undefined;
      }
      commitListNode.current = node;
      if (!node) return;
      node.scrollTop = position.scroll ?? 0;
      if (focusedCommit.current) {
        const target = Array.from(node.querySelectorAll<HTMLButtonElement>('[data-commit-id]')).find(
          (button) => button.dataset.commitId === focusedCommit.current
        );
        target?.focus({ preventScroll: true });
        focusedCommit.current = undefined;
      }
    },
    [position]
  );
}

/** Explicit comparison takes two picks. Shift can also extend a saved or initially selected commit. */
export function useCommitRange(selection: CommitSelection | undefined, chosen: PrCommit[]) {
  const [comparing, setComparing] = useState(false);
  const [anchor, setAnchor] = useState<{ url: string; sha: string }>();
  const marks = new Map<string, TimelineMark>();
  chosen.forEach(({ sha }, i) => {
    marks.set(sha, chosen.length === 1 ? 'single' : !i ? 'oldest' : i === chosen.length - 1 ? 'newest' : 'middle');
  });

  function reset() {
    setComparing(false);
    setAnchor(undefined);
  }
  function start(url: string, commit: PrCommit, shift: boolean) {
    // When crossing a stack boundary the click starts a new range in that PR.
    let from: string | undefined;
    if ((comparing || shift) && anchor?.url === url) from = anchor.sha;
    else if (shift && selection?.url === url) from = selection.firstSha;
    if (from && from !== commit.sha) setComparing(false);
    setAnchor({ url, sha: from || commit.sha });
    return from;
  }
  return {
    reset,
    start,
    marks,
    comparing,
    anchor: anchor?.sha,
    toggle: () => {
      setComparing(!comparing);
      setAnchor(undefined);
    },
  };
}

type Range = ReturnType<typeof useCommitRange>;

export function CommitTimelineHeading({
  open,
  toggle,
  count,
  canCompare,
  range,
  clear,
}: {
  open: boolean;
  toggle: () => void;
  count: number | string;
  canCompare: boolean;
  range: Range;
  clear: () => void;
}) {
  const selected = range.marks.size > 1;
  return (
    <>
      <div className="commit-timeline-heading">
        <button className="commit-section-toggle" onClick={toggle} aria-expanded={open}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Commits <span>{count}</span>
        </button>
        {open && canCompare && (
          <div className="commit-range-controls">
            <label title="Choose two commits, or Shift-click to extend the current selection">
              <input
                type="checkbox"
                aria-label={selected ? 'Clear range' : range.comparing ? 'Cancel comparison' : 'Compare range'}
                checked={range.comparing || selected}
                onChange={() => {
                  if (selected) {
                    range.reset();
                    clear();
                  } else range.toggle();
                }}
              />
              <GitCompareArrows size={14} aria-hidden="true" />
              <span>{selected ? 'Clear range' : range.comparing ? 'Cancel' : 'Compare range'}</span>
            </label>
          </div>
        )}
      </div>
      {open && canCompare && range.comparing && !selected && (
        <p className="commit-range-hint" role="status">
          {range.anchor ? (
            <>
              From <code>{short(range.anchor)}</code> · Choose the other end
            </>
          ) : (
            'Choose the first commit'
          )}
        </p>
      )}
    </>
  );
}

function navigate(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const direction =
    event.key === 'ArrowDown' || event.key.toLowerCase() === 'j'
      ? 1
      : event.key === 'ArrowUp' || event.key.toLowerCase() === 'k'
        ? -1
        : 0;
  if (!direction) return;
  event.preventDefault();
  event.stopPropagation();
  const list = event.currentTarget.closest('.commit-list');
  if (!list) return;
  const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('[data-commit-id]'));
  const next = buttons[buttons.indexOf(event.currentTarget) + direction];
  if (!next) return;
  next.focus({ preventScroll: true });
  next.closest('.commit-entry')?.scrollIntoView({ block: 'nearest' });
  next.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: event.shiftKey }));
}

function Author({ commit }: { commit: PrCommit }) {
  return commit.author.login ? (
    <GitHubAuthor login={commit.author.login} />
  ) : (
    <span title={commit.author.name}>{commit.author.name}</span>
  );
}

export function CommitTimelineRow({
  commit,
  repo,
  id,
  mark,
  viewed,
  busy,
  select,
  warm,
  cancel,
}: {
  commit: PrCommit;
  repo?: string;
  id: string;
  mark?: TimelineMark;
  viewed: boolean;
  busy: boolean;
  select: (shift: boolean) => void;
  warm?: () => void;
  cancel?: () => void;
}) {
  const title = subject(commit);
  return (
    <div className="commit-entry" data-mark={mark}>
      <button
        data-commit-id={id}
        className={viewed ? 'commit-row' : 'commit-row is-unviewed'}
        title={title + (viewed ? ' · All files viewed' : ' · Unviewed files') + ' · Shift-click to extend'}
        aria-pressed={!!mark}
        aria-busy={busy}
        onPointerEnter={warm}
        onPointerLeave={cancel}
        onFocus={warm}
        onBlur={cancel}
        onKeyDown={navigate}
        onClick={(e) => select(e.shiftKey)}
      >
        <span className="commit-view-indicator" aria-hidden="true">
          {viewed ? <Check size={12} /> : <span className="pr-unread-dot" />}
        </span>
        <span className="sr-only">{viewed ? 'Viewed: ' : 'Unviewed: '}</span>
        <span className="commit-row-title">{title}</span>
        <span className="sr-only"> {short(commit.sha)}</span>
      </button>
      <div className="commit-row-meta">
        <CommitBadge sha={commit.sha} repo={repo} />
        <Author commit={commit} />
        {commit.parents.length > 1 && <GitMerge size={13} aria-label="Merge commit" />}
        <time title={commit.committedAt}>{commit.committedAt ? timeAgo(commit.committedAt) : ''}</time>
      </div>
    </div>
  );
}

export function CommitDetails({
  chosen,
  selection,
  snapshot,
  list,
  onParent,
}: {
  chosen: PrCommit[];
  selection: CommitSelection;
  snapshot?: PrChanges;
  list?: PrCommits;
  onParent: (parentSha: string | undefined) => void;
}) {
  const first = chosen.at(0),
    last = chosen.at(-1);
  if (!first || !last) return null;
  const range = chosen.length > 1;
  const { baseRepo, headRepo } = list?.metadata ?? {};
  const parent = selection.parentSha ?? first.parents[0];
  const body = splitMessage(first.message).body;
  const totals = snapshot?.files.reduce(
    (sum, file) => {
      sum.added += file.additions;
      sum.deleted += file.deletions;
      return sum;
    },
    { added: 0, deleted: 0 }
  );

  function byline(commit: PrCommit) {
    return (
      <div className="commit-detail-meta">
        <Author commit={commit} />
        <time title={commit.authoredAt}>{commit.authoredAt ? timeAgo(commit.authoredAt) : ''}</time>
        {commit.verified && <span className="commit-verified">Verified</span>}
        {range && <CommitBadge sha={commit.sha} repo={headRepo} />}
      </div>
    );
  }
  return (
    <div className="commit-detail">
      <div className="commit-detail-title">
        <h2>{range ? `${chosen.length} commits · ${short(first.sha)} → ${short(last.sha)}` : subject(first)}</h2>
        {list && (
          <Button
            variant="ghost"
            size="sm"
            aria-label="Open comparison on GitHub"
            onClick={() =>
              void window.electronAPI.openExternal(
                (!range && parent === first.parents[0]) || !parent
                  ? last.url
                  : `https://github.com/${list.metadata.baseRepo}/compare/${parent}...${last.sha}`
              )
            }
          >
            <ExternalLink size={14} />
          </Button>
        )}
        {totals && !snapshot?.filesTruncated && (
          <span className="commit-deltas">
            <span>+{totals.added}</span>
            <span>−{totals.deleted}</span>
          </span>
        )}
      </div>
      <div className="commit-baseline">
        {!range && byline(first)}
        {list && (
          <span>
            <RepositoryBadge repo={list.metadata.baseRepo} />{' '}
            <PrBadge url={selection.url} title={list.metadata.title} />
          </span>
        )}
        <span className="commit-endpoints">
          {first.parents.length > 1 ? (
            <select
              aria-label="Compare with parent"
              value={parent}
              onChange={(e) => onParent(e.target.value === first.parents[0] ? undefined : e.target.value)}
            >
              {first.parents.map((sha, i) => (
                <option key={sha} value={sha}>
                  Parent {i + 1} · {short(sha)}
                  {i === 0 ? ' (default)' : ''}
                </option>
              ))}
            </select>
          ) : parent ? (
            <CommitBadge sha={parent} repo={baseRepo} />
          ) : (
            'Initial commit'
          )}
          {' → '}
          <CommitBadge sha={last.sha} repo={headRepo} />
        </span>
      </div>
      {!range && body && <p className="commit-message-body">{body}</p>}
      {range && (
        <details className="commit-messages">
          <summary>Commit messages ({chosen.length})</summary>
          {chosen.map((commit) => {
            const message = splitMessage(commit.message);
            return (
              <article key={commit.sha}>
                <h3>{message.title || short(commit.sha)}</h3>
                {byline(commit)}
                {message.body && <p className="commit-message-body">{message.body}</p>}
              </article>
            );
          })}
        </details>
      )}
      <details className="commit-metadata">
        <summary>Commit metadata</summary>
        <p>
          Viewed progress is for this comparison and does not affect {list ? 'the full PR' : 'the branch’s Changes'}.
        </p>
        {chosen.map((c) => (
          <p key={c.sha}>
            <CommitBadge sha={c.sha} repo={headRepo} /> · Authored {c.authoredAt || 'date unavailable'}
            {' · '}Committed by {c.committer || c.author.name} · {c.committedAt || 'date unavailable'}
            {' · '}
            {c.parents.length} {c.parents.length === 1 ? 'parent' : 'parents'}
          </p>
        ))}
      </details>
    </div>
  );
}
