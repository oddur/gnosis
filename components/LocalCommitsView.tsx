import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from './ui/button';
import { LoadingIndicator, LoadingState } from './LoadingState';
import { PrChangesView } from './PrChangesView';
import { CommitBadge } from './EntityBadge';
import { changeFileKey } from './PrFileInspection';
import { useFileProgress, registerSharedChangeProgress } from '../lib/file-view-progress';
import { commitSelectionKey, commitViewedKey, type CommitSelection, type PrCommit } from '../lib/pr-commits';
import {
  commitSummaryKey,
  rangeSelection,
  selectedLocalCommits,
  splitMessage,
  type LocalCommits,
} from '../lib/local-commits';
import { worktreeUrl } from '../lib/local-url';
import type { LocalBase } from '../lib/local-work-base';
import type { PrChanges } from '../lib/pr-changes';
import type { Preferences } from '../lib/types';
import type { ReviewSubject } from '../lib/workbench';
import { loadLocalViewed } from '../lib/local-viewed';
import { CommitDetails, CommitTimelineHeading, CommitTimelineRow, useCommitList, useCommitRange } from './CommitTimeline';

/** How often the open tab checks whether the worktree moved, while the window is visible. */
const DISK_CHECK_MS = 60_000;
const short = (sha: string) => sha.slice(0, 7);
const title = (commit: PrCommit) => splitMessage(commit.message).title || short(commit.sha);
const message = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  );
/** What the reader looks at: the uncommitted work, or one commit or a range of the list. */
type Choice = { kind: 'uncommitted' } | { kind: 'commits'; selection: CommitSelection };
const choiceKey = (choice: Choice | undefined) =>
  !choice ? '' : choice.kind === 'uncommitted' ? 'uncommitted' : commitSelectionKey(choice.selection);
const savedKey = (path: string) => `gnosis-local-commits:v1:${path}`;
function readSaved(path: string): Choice | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(savedKey(path)) ?? 'null') as {
      kind?: unknown;
      selection?: unknown;
    } | null;
    if (value?.kind === 'uncommitted') return { kind: 'uncommitted' };
    // Checked against the list once it loads (selectedLocalCommits): a stale or foreign selection is dropped.
    if (value?.kind === 'commits' && value.selection && typeof value.selection === 'object')
      return { kind: 'commits', selection: value.selection as CommitSelection };
    return undefined;
  } catch {
    return undefined;
  }
}
/** Commit comparisons read this session: Git objects never change, so a comparison read once stays right. */
const comparisons = new Map<string, PrChanges>();
function keep(key: string, value: PrChanges) {
  comparisons.delete(key);
  comparisons.set(key, value);
  for (const old of [...comparisons.keys()].slice(0, Math.max(0, comparisons.size - 30))) comparisons.delete(old);
}

/**
 * A worktree's Commits tab (docs/local-work.md, iteration 3), shaped as a PR's (PrCommitsView): the branch's commits
 * since the Branch scope's base, newest first, each with its message; the uncommitted work on top when there is any.
 * A commit or a range shows its diff through the same PrChangesView a PR's commit does, read from the clone's Git
 * objects. Commit messages are text, never markup.
 */
export function LocalCommitsView({
  target,
  base,
  subject,
  preferences,
  active,
  onOpenCurrentFile,
}: {
  /** The tab shows: only then does it check the worktree on disk. */
  active: boolean;
  target: { repo: string; path: string };
  /** The Branch scope's base (the header's base menu): the commits listed are the ones after it. */
  base: LocalBase;
  subject: ReviewSubject;
  preferences: Preferences;
  /** Opens a file in Changes, in the Branch scope. */
  onOpenCurrentFile: (url: string, path: string) => void;
}) {
  const progress = useFileProgress();
  const [list, setList] = useState<LocalCommits>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [onDisk, setOnDisk] = useState(false);
  const [choice, setChoice] = useState<Choice | undefined>(() => readSaved(target.path));
  const [snapshot, setSnapshot] = useState<{ key: string; value: PrChanges }>();
  const [opening, setOpening] = useState('');
  const [comparisonError, setComparisonError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [commitsOpen, setCommitsOpen] = useState(true);
  const [filesOpen, setFilesOpen] = useState(true);
  const request = useRef(0);
  const baseKey = JSON.stringify(base);

  const load = useCallback(async () => {
    const id = ++request.current;
    // A refresh reads every comparison again: main may have dropped its copy, and file reads need it.
    const url = worktreeUrl(target.path);
    for (const [saved, value] of comparisons) if (value.url === url) comparisons.delete(saved);
    setLoading(true);
    setError('');
    try {
      const value = await window.electronAPI.getLocalWorkCommits({ repo: target.repo, path: target.path, base });
      if (id !== request.current) return;
      setList(value);
      setOnDisk(false);
      // Keep the reader's choice when this reading still has it; else the newest commit, else the uncommitted work.
      setChoice((previous) => {
        if (previous?.kind === 'uncommitted' && value.uncommitted) return previous;
        if (previous?.kind === 'commits') {
          const moved = {
            ...previous.selection,
            url: value.url,
            prBaseSha: value.from ?? '',
            prHeadSha: value.head ?? '',
          };
          try {
            selectedLocalCommits(value, moved);
            return { kind: 'commits', selection: moved };
          } catch {
            /* Not in this reading. */
          }
        }
        const newest = value.commits.at(-1);
        const latest = newest && rangeSelection(value, newest.sha);
        if (latest) return { kind: 'commits', selection: latest };
        return value.uncommitted ? { kind: 'uncommitted' } : undefined;
      });
    } catch (reason) {
      if (id === request.current) setError(message(reason));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [target.repo, target.path, baseKey]);
  useEffect(() => {
    void load();
    return () => {
      request.current++;
    };
  }, [load]);
  useEffect(() => {
    try {
      if (choice) localStorage.setItem(savedKey(target.path), JSON.stringify(choice));
    } catch {
      /* Kept for this visit. */
    }
  }, [choice, target.path]);
  // Changes on disk (a commit, an edit): offered, never re-rendered under the reader.
  const state = list?.state;
  useEffect(() => {
    if (!state || !active) return;
    let alive = true;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      // A reply to a check made before a later read describes an older list: dropped.
      const generation = request.current;
      void window.electronAPI
        .getLocalWorkState(target.repo, target.path)
        .then((now) => {
          if (alive && generation === request.current && now !== state) setOnDisk(true);
        })
        .catch(() => {});
    };
    // Once on showing the tab again, then on focus and every minute while it shows.
    check();
    const timer = setInterval(check, DISK_CHECK_MS);
    window.addEventListener('focus', check);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [state, active, target.repo, target.path]);

  let chosen: PrCommit[] = [];
  try {
    if (list && choice?.kind === 'commits') chosen = selectedLocalCommits(list, choice.selection);
  } catch {
    /* Replaced on the next reading. */
  }
  const key =
    choice?.kind === 'uncommitted' ? (list?.uncommitted ? 'uncommitted' : '') : chosen.length ? choiceKey(choice) : '';
  const shown = snapshot?.key === key && key ? snapshot.value : undefined;
  // Read the comparison the reader chose: a commit's from Git objects, the uncommitted work from the working tree.
  useEffect(() => {
    setComparisonError('');
    if (!key || !choice || !list) {
      setOpening('');
      return;
    }
    let alive = true;
    const saved = choice.kind === 'commits' ? comparisons.get(key) : undefined;
    if (saved) {
      setOpening('');
      setSnapshot({ key, value: saved });
      return;
    }
    setOpening(key);
    const read =
      choice.kind === 'commits'
        ? window.electronAPI
            .getLocalWorkCommit({ repo: target.repo, path: target.path, selection: choice.selection })
            .then((value) => {
              keep(key, value);
              return value;
            })
        : window.electronAPI
            .getLocalWorkChanges({ repo: target.repo, path: target.path, scope: 'uncommitted', base })
            .then(async (value) => {
              // As Changes does: the viewed versions first, then each file's content alias, so marks are shared.
              await loadLocalViewed(value.url);
              registerSharedChangeProgress(value, new Map());
              return value;
            });
    void read
      .then((value) => {
        if (alive) setSnapshot({ key, value });
      })
      .catch((reason: unknown) => {
        if (alive) setComparisonError(message(reason));
      })
      .finally(() => {
        if (alive) setOpening('');
      });
    return () => {
      alive = false;
    };
  }, [key, attempt, list]);
  // A commit whose every file is viewed is marked viewed, as a PR's commit is. A range proves nothing per commit.
  const first = chosen.at(0);
  useEffect(() => {
    if (!shown?.comparison || !choice || choice.kind !== 'commits' || chosen.length !== 1 || !first) return;
    const viewed =
      !shown.filesTruncated &&
      shown.files.every((file) => progress.isFileViewed(changeFileKey({ snapshot: shown, file, key: file.path })));
    // The same key the row reads: a root commit's parent is '' (not the empty tree).
    const summary = commitSummaryKey(shown.url, choice.selection, first);
    if (progress.isFileViewed(summary) !== viewed) void progress.markFileViewed(summary, viewed);
  }, [shown, first, chosen.length, progress]);

  const position = useRef<{ scroll?: number }>({});
  const attachCommitList = useCommitList(position.current);
  const range = useCommitRange(choice?.kind === 'commits' ? choice.selection : undefined, chosen);
  function choose(commit: PrCommit, start?: string) {
    if (!list) return;
    const selection = rangeSelection(list, commit.sha, start);
    if (selection) setChoice({ kind: 'commits', selection });
  }
  const last = chosen.at(-1);
  const newestFirst = list ? [...list.commits].reverse() : [];
  const more = list ? list.total - list.commits.length : 0;
  const detached = !!list?.head && !list.branch;
  const sidebar = (
    <>
      <CommitTimelineHeading open={commitsOpen} toggle={() => setCommitsOpen((v) => !v)}
        count={list?.total ?? '—'} canCompare={newestFirst.length > 1} range={range}
        clear={() => { if (last) choose(last); }} />
      {commitsOpen && (
        <div className="commit-browser" data-files-open={filesOpen}>
          <div ref={attachCommitList} className="commit-list local-commit-list" aria-label="Commits">
            {list && (
              <p className="commit-inherited local-commits-since">
                {detached ? `Detached HEAD at ${short(list.head ?? '')} · ` : ''}
                {list.head ? `Since ${list.baseLabel}` : 'No commits yet'}
              </p>
            )}
            {list?.warnings.map((warning) => (
              <p className="commit-inherited" role="status" key={warning}>
                {warning}
              </p>
            ))}
            {!!list?.uncommitted && (
              <div className="commit-entry local-uncommitted-entry">
                <button
                  className="commit-row"
                  data-local-uncommitted=""
                  aria-pressed={choice?.kind === 'uncommitted'}
                  aria-busy={opening === 'uncommitted'}
                  title="Changes since the last commit, untracked files included"
                  onClick={() => {
                    setChoice({ kind: 'uncommitted' });
                    range.reset();
                  }}
                >
                  <span className="commit-row-title">Uncommitted changes</span>
                </button>
                <div className="commit-row-meta">
                  <span>
                    {list.uncommitted} {list.uncommitted === 1 ? 'file' : 'files'} · not committed yet
                  </span>
                </div>
              </div>
            )}
            {list && (
              <div className="commit-pr-commits">
                {newestFirst.map((commit) => (
                  <CommitTimelineRow
                    key={commit.sha}
                    id={commit.sha}
                    commit={commit}
                    viewed={progress.isFileViewed(commitViewedKey(list.url, commit.sha, commit.parents.at(0) ?? ''))}
                    mark={range.marks.get(commit.sha)}
                    busy={opening !== '' && range.marks.has(commit.sha)}
                    select={shift => choose(commit, range.start(list.url, commit, shift))}
                  />
                ))}
              </div>
            )}
            {more > 0 && (
              <p className="commit-inherited local-commits-more">
                {more.toLocaleString('en-US')} older {more === 1 ? 'commit' : 'commits'} not shown
              </p>
            )}
            {list && !list.commits.length && !list.uncommitted && (
              <p className="commit-inherited local-commits-empty" role="status">
                {!list.head
                  ? 'This branch has no commits yet.'
                  : detached
                    ? `No commits since ${list.baseLabel}, and nothing uncommitted.`
                    : `This branch has no commits since ${list.baseLabel}, and nothing uncommitted.`}
              </p>
            )}
            {list && !list.commits.length && !!list.uncommitted && (
              <p className="commit-inherited local-commits-empty">
                {list.head ? `No commits since ${list.baseLabel}.` : 'No commits yet.'}
              </p>
            )}
            {!list && loading && <LoadingState compact title="Loading commits…" />}
          </div>
        </div>
      )}
    </>
  );
  const header =
    choice?.kind === 'uncommitted' && list?.uncommitted ? (
      <div className="commit-detail" key="uncommitted">
        <div className="commit-detail-title">
          <h2>Uncommitted changes</h2>
        </div>
        <div className="commit-baseline">
          <span>
            {list.head ? (
              <>
                Last commit <CommitBadge sha={list.head} /> → working tree
              </>
            ) : (
              'No commits yet → working tree'
            )}
          </span>
        </div>
      </div>
    ) : first && last && choice?.kind === 'commits' ? (
      <CommitDetails key={key} chosen={chosen} selection={choice.selection} snapshot={shown}
        onParent={parentSha => setChoice({ kind: 'commits', selection: { ...choice.selection, parentSha } })} />
    ) : null;
  const status =
    error && !list ? (
      <div className="changes-empty" role="alert">
        <strong>Can’t read this branch’s commits</strong>
        <p>{error}</p>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    ) : comparisonError ? (
      <div className="changes-notice" role="alert">
        {comparisonError}
        <button
          onClick={() => {
            comparisons.delete(key);
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </button>
      </div>
    ) : !shown ? (
      key || loading ? (
        <LoadingState className="commits-loading" title={key ? 'Loading this comparison…' : 'Loading commits…'} />
      ) : (
        <p className="changes-empty">
          {list && !list.commits.length && !list.uncommitted
            ? 'Nothing to show: no commits and no uncommitted changes.'
            : 'Select a commit to inspect its changes.'}
        </p>
      )
    ) : !shown.files.length ? (
      <p className="changes-empty">This comparison has no file changes.</p>
    ) : null;
  return (
    <div className="pr-commits local-commits" data-local-commits={target.path}>
      {onDisk && (
        <div className="changes-notice local-on-disk" role="status">
          <span>
            <strong>Changes on disk</strong> This worktree changed since the commits were read.
          </span>
          <button disabled={loading} onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
            Refresh
          </button>
        </div>
      )}
      {error && list && (
        <div className="changes-notice" role="alert">
          <span>
            <strong>Couldn’t refresh</strong> {error} Showing the commits as they were.
          </span>
        </div>
      )}
      <PrChangesView
        key={`${key}:${shown ? 'ready' : 'pending'}`}
        subject={subject}
        preferences={preferences}
        commit={{
          snapshot: shown,
          breadcrumbs:
            choice?.kind === 'commits' && first && last
              ? [
                  {
                    id: 'commit',
                    kind: 'commit' as const,
                    label:
                      chosen.length > 1 ? `${chosen.length} commits: ${title(first)} → ${title(last)}` : title(last),
                    title: chosen.map((commit) => `${title(commit)} · ${short(commit.sha)}`).join(' → '),
                  },
                ]
              : [],
          fileStatus: comparisonError ? (
            'File list unavailable. Retry the comparison.'
          ) : key ? (
            <LoadingIndicator announce={false}>Loading changed files…</LoadingIndicator>
          ) : (
            'Select a commit to load its files.'
          ),
          tools: (
            <Button variant="ghost" size="sm" title="Refresh commits" disabled={loading} onClick={() => void load()}>
              <RefreshCw size={14} className={loading ? 'motion-safe:animate-spin' : undefined} />
              <span className="toolbar-label is-secondary">{loading ? 'Loading…' : 'Refresh commits'}</span>
            </Button>
          ),
          sidebar,
          header,
          status,
          filesOpen,
          toggleFiles: () => setFilesOpen((v) => !v),
          onOpenCurrentFile,
        }}
      />
    </div>
  );
}
