import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, FolderGit2, GitBranch, RefreshCw } from 'lucide-react';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { LoadingState } from './LoadingState';
import { PrChangesView } from './PrChangesView';
import { WorkspaceIcon } from './WorkspaceIcon';
import { worktreeLabel, worktreeStates, worktreeSummary, type LocalWorkSnapshot } from '../lib/local-work';
import {
  chooseBase,
  describeBase,
  localSubject,
  openPrForBranch,
  sameBase,
  validBase,
  type LocalBase,
  type LocalChanges,
  type LocalScope,
  type LocalWorkBases,
} from '../lib/local-work-base';
import { registerSharedChangeProgress } from '../lib/file-view-progress';
import type { ReviewMember } from '../lib/workbench';
import type { Preferences } from '../lib/types';
import type { LocalWorkTarget } from './LocalWorkNav';
import { PrScopeSwitch } from './PrScopeSwitch';
import { sharedViewedKeys, type PrScope } from '../lib/local-pr-link';
import { forgetInspection, inspectionData } from '../lib/inspection-cache';
import { currentChanges } from '../lib/moved-symbols-plan';

/** How often an open worktree checks whether its changes on disk moved, while the window is visible. */
const DISK_CHECK_MS = 60_000;
const message = (reason: unknown) =>
  (reason instanceof Error ? reason.message : String(reason)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  );

/** The reader's scope and base override for one worktree, on this computer. */
interface Saved {
  scope?: LocalScope;
  base?: LocalBase;
}
const savedKey = (path: string) => `gnosis-local-work-compare:v1:${path}`;
function readSaved(path: string): Saved {
  try {
    const value = JSON.parse(localStorage.getItem(savedKey(path)) ?? '{}') as Saved;
    return {
      ...(value.scope === 'branch' || value.scope === 'uncommitted' ? { scope: value.scope } : {}),
      ...(validBase(value.base) ? { base: validBase(value.base) } : {}),
    };
  } catch {
    return {};
  }
}
function writeSaved(path: string, value: Saved) {
  try {
    localStorage.setItem(savedKey(path), JSON.stringify(value));
  } catch {
    /* Kept for this visit. */
  }
}

/**
 * One worktree opened from Local work as a `local` review subject (docs/local-work.md, phase 2). Changes renders
 * through the same components as a PR's. Branch scope compares the base with the working tree, untracked files
 * included; Uncommitted compares HEAD with it. Changes on disk never re-render under the reader: a notice offers
 * Refresh.
 */
export function LocalWorkspace({
  target,
  snapshot,
  origin,
  knownPrs,
  prsLoaded = true,
  preferences,
  onBack,
  embedded,
}: {
  target: LocalWorkTarget;
  snapshot: LocalWorkSnapshot | undefined;
  origin: string;
  /** The PRs the workbench knows, to find this branch's open PR and its base. */
  knownPrs: readonly ReviewMember[];
  /** The queue has loaded, so `knownPrs` is complete enough to pin the PR base. */
  prsLoaded?: boolean;
  preferences: Preferences | null;
  onBack: () => void;
  /**
   * Phase 3: the worktree inside its open PR's Changes tab. The PR's workspace holds the header and tabs; this shows
   * the local scope the PR's scope switch chose, and switches back to the PR.
   */
  embedded?: { pr: ReviewMember; scope: LocalScope; onScope: (scope: PrScope) => void };
}) {
  const repo = snapshot?.repos.find((entry) => entry.repo.toLowerCase() === target.repo.toLowerCase());
  const worktree = repo?.worktrees.find((entry) => entry.path === target.path);
  const branch = worktree?.branch ?? worktree?.status?.branch;
  const [saved, setSaved] = useState(() => readSaved(target.path));
  const scope = embedded?.scope ?? saved.scope ?? 'branch';
  const [bases, setBases] = useState<LocalWorkBases>();
  const [basesRead, setBasesRead] = useState(false);
  // The branch's open PR, once the base menu knows where the branch pushes (a stranger's fork never matches).
  const livePr = embedded
    ? embedded.pr
    : basesRead
      ? openPrForBranch(knownPrs, target.repo, branch, bases?.upstreamRepo)
      : undefined;
  const liveBase = livePr ? chooseBase(livePr) : undefined;
  // The PR base is pinned once per visit: a queue update never moves the diff under the reader; a change is offered.
  const [pinned, setPinned] = useState<LocalBase | null>();
  // Pin once the queue has loaded: before, a PR the queue will show is not known yet. A queue that never loads (not
  // signed in) waits no more than a few seconds.
  const [queueWaitOver, setQueueWaitOver] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setQueueWaitOver(true), 4_000);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (basesRead && pinned === undefined && (prsLoaded || queueWaitOver)) setPinned(liveBase ?? null);
  }, [basesRead, prsLoaded, queueWaitOver, liveBase?.kind === 'pr' ? liveBase.url : '']);
  const prKey = (value: LocalBase | null | undefined) =>
    value?.kind === 'pr' ? `${value.url}\u0000${value.branch}` : '';
  const prMoved = scope === 'branch' && pinned !== undefined && !saved.base && prKey(liveBase) !== prKey(pinned);
  const prBase = pinned?.kind === 'pr' ? pinned : undefined;
  const base: LocalBase = saved.base ?? prBase ?? { kind: 'default' };
  const [changes, setChanges] = useState<LocalChanges>();
  const [loadedKey, setLoadedKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [onDisk, setOnDisk] = useState(false);
  const request = useRef(0);
  const ready = pinned !== undefined;
  const requestKey = JSON.stringify([target.repo, target.path, scope, base]);

  function save(next: Saved) {
    setSaved(next);
    writeSaved(target.path, next);
  }
  async function load() {
    const id = ++request.current;
    const key = requestKey;
    setLoading(true);
    setError('');
    // Another scope or base: the old diff must not stay on screen under the new choice.
    if (key !== loadedKey) setChanges(undefined);
    try {
      const value = await window.electronAPI.getLocalWorkChanges({ repo: target.repo, path: target.path, scope, base });
      if (id !== request.current) return;
      // The revision is stable across edits: drop the contents read for the previous list before showing this one.
      forgetInspection([value.url]);
      // Viewed keys on each file's content: register the aliases before the files show. Inside its PR, a file that
      // reads exactly as the PR shows it keeps the PR's mark, when the PR's file list is at hand.
      // Only the PR's current revision: the cache's latest entry for its url may be an older head.
      const prChanges = embedded && currentChanges(embedded.pr, inspectionData.peekChanges);
      registerSharedChangeProgress(value, sharedViewedKeys(value, prChanges || undefined));
      if (embedded && !prChanges)
        void inspectionData
          .readChanges(embedded.pr, false, true)
          .then((read) => {
            if (id === request.current)
              registerSharedChangeProgress(
                value,
                sharedViewedKeys(
                  value,
                  currentChanges(embedded.pr, () => read)
                )
              );
          })
          .catch(() => {});
      setChanges(value);
      setLoadedKey(key);
      setOnDisk(false);
    } catch (reason) {
      if (id === request.current) setError(message(reason));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (ready) void load();
  }, [requestKey, ready]);
  useEffect(() => {
    let alive = true;
    void window.electronAPI
      .getLocalWorkBases(target.repo, target.path)
      .then((value) => {
        if (alive) setBases(value);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setBasesRead(true);
      });
    return () => {
      alive = false;
    };
  }, [target.repo, target.path, changes?.local.head]);
  // Changes on disk: checked on focus and every minute while visible, never re-rendered under the reader.
  const state = changes?.local.state;
  useEffect(() => {
    if (!state) return;
    let alive = true;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      void window.electronAPI
        .getLocalWorkState(target.repo, target.path)
        .then((now) => {
          if (alive && now !== state) setOnDisk(true);
        })
        .catch(() => {});
    };
    const timer = setInterval(check, DISK_CHECK_MS);
    window.addEventListener('focus', check);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [state, target.repo, target.path]);

  // Only a list read for the current scope and base is shown.
  const shown = loadedKey === requestKey ? changes : undefined;
  const subject = useMemo(() => (shown ? localSubject(shown) : undefined), [shown]);
  const heading = useRef<HTMLHeadingElement>(null);
  // The reader lands on the worktree's name, as a PR's workspace lands on its title.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const label = worktree
    ? worktreeLabel(worktree)
    : (changes?.metadata.title ?? target.path.split(/[\\/]/).pop() ?? target.path);
  const summary = worktree ? worktreeSummary(worktree) : '';
  const states = worktree ? worktreeStates(worktree) : [];
  const defaultBranch = bases?.defaultBranch ?? repo?.defaultBranch;
  const parent = bases?.parent;
  const suggestParent = scope === 'branch' && parent && !saved.base && base.kind !== 'pr';
  const pr = prBase;
  const choose = (next: LocalBase | undefined) => {
    if (embedded) {
      save({ ...saved, base: next });
      embedded.onScope('branch');
    } else save({ ...saved, scope: 'branch', base: next });
  };

  const scopeSwitch = embedded ? (
    <PrScopeSwitch scope={scope} onChange={embedded.onScope} />
  ) : (
    <div className="stack-changes-switch" role="group" aria-label="Compare">
      <Button
        size="sm"
        variant={scope === 'branch' ? 'secondary' : 'ghost'}
        aria-pressed={scope === 'branch'}
        title="Everything on this branch since its base, uncommitted work included"
        onClick={() => save({ ...saved, scope: 'branch' })}
      >
        Branch
      </Button>
      <Button
        size="sm"
        variant={scope === 'uncommitted' ? 'secondary' : 'ghost'}
        aria-pressed={scope === 'uncommitted'}
        title="Changes since the last commit"
        onClick={() => save({ ...saved, scope: 'uncommitted' })}
      >
        Uncommitted
      </Button>
    </div>
  );
  const baseMenu =
    scope === 'branch' ? (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="local-base-trigger"
              title="The commit these changes start from"
            >
              <span className="local-base-prefix">Base</span>
              <span className="local-base-name">{shown?.local.baseLabel ?? describeBase(base, defaultBranch)}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent className="local-base-menu" align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Compare against</DropdownMenuLabel>
            {pr && (
              <DropdownMenuItem onClick={() => choose(undefined)} data-checked={!saved.base || undefined}>
                {describeBase(pr)}
                <span className="local-base-detail">PR base</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onClick={() => choose(pr ? { kind: 'default' } : undefined)}
              data-checked={(pr ? !!saved.base && saved.base.kind === 'default' : !saved.base) || undefined}
            >
              {defaultBranch ?? 'Default branch'}
              <span className="local-base-detail">Default branch</span>
            </DropdownMenuItem>
            {parent && (
              <DropdownMenuItem
                onClick={() => choose({ kind: 'branch', ref: parent.branch })}
                data-checked={(saved.base && sameBase(saved.base, { kind: 'branch', ref: parent.branch })) || undefined}
              >
                {parent.branch}
                <span className="local-base-detail">Local branch this one builds on</span>
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={!bases?.commits.length}>Compare commits…</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="local-base-menu local-base-commits">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Show changes after</DropdownMenuLabel>
                {bases?.commits.map((commit) => (
                  <DropdownMenuItem
                    key={commit.sha}
                    onClick={() =>
                      choose({ kind: 'commit', sha: commit.sha, label: `after ${commit.sha.slice(0, 7)}` })
                    }
                  >
                    <code>{commit.sha.slice(0, 7)}</code>
                    <span className="local-base-subject">{commit.subject}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;
  const toolbar = (
    <>
      {scopeSwitch}
      {baseMenu}
      {suggestParent && (
        <Button
          variant="ghost"
          size="sm"
          className="local-base-suggestion"
          onClick={() => choose({ kind: 'branch', ref: parent.branch })}
        >
          Compare against {parent.branch}?
        </Button>
      )}
      {embedded && (
        <span
          className="local-comments-off"
          title="Local lines aren’t on GitHub, so comments and suggestions are off here. Switch to PR to comment."
        >
          Comments: PR scope only
        </span>
      )}
    </>
  );
  const notices = (onDisk || prMoved || (!!shown && !!error) || !!shown?.local.warnings.length) && (
    <div className="local-workspace-notices">
      {onDisk && (
        <div className="changes-notice local-on-disk" role="status">
          <span>
            <strong>Changes on disk</strong> These files changed since you opened them.
          </span>
          <button disabled={loading} onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
            Refresh
          </button>
        </div>
      )}
      {shown && error && (
        <div className="changes-notice" role="alert">
          <span>
            <strong>Couldn’t refresh</strong> {error} Showing the changes as they were.
          </span>
        </div>
      )}
      {prMoved && (
        <div className="changes-notice" role="status">
          <span>
            {liveBase?.kind === 'pr'
              ? `This branch’s PR now targets ${liveBase.branch} (PR #${liveBase.number}).`
              : 'This branch no longer has an open PR.'}
          </span>
          <button onClick={() => setPinned(liveBase ?? null)}>
            {liveBase?.kind === 'pr' ? 'Compare against it' : 'Compare against the default branch'}
          </button>
        </div>
      )}
      {shown?.local.warnings.map((warning) => (
        <p className="changes-notice" role="status" key={warning}>
          {warning}
        </p>
      ))}
    </div>
  );
  const body = (
    <div className="pr-changes-tab local-workspace-changes">
      {shown && subject && preferences ? (
        <PrChangesView
          key={`${subject.id}:${shown.local.scope}:${JSON.stringify(shown.local.base)}`}
          subject={subject}
          preferences={preferences}
          local={{ snapshot: shown }}
          toolbar={toolbar}
        />
      ) : error ? (
        <div className="changes-empty" role="alert">
          <strong>Can’t read this worktree</strong>
          <p>{error}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      ) : loading || !ready || (shown && !preferences) ? (
        <LoadingState title="Reading local changes…" />
      ) : null}
    </div>
  );
  if (embedded)
    return (
      <div className="pr-local-scope" data-pr-local-scope={scope} data-pr-worktree={target.path}>
        {notices}
        {body}
      </div>
    );

  return (
    <main className="pr-summary-page showing-changes local-workspace" data-local-workspace={target.path}>
      <div className="pr-summary-toolbar">
        <div className="pr-summary-toolbar-inner">
          <Button variant="ghost" size="sm" className="local-workspace-back" onClick={onBack}>
            <ChevronLeft size={15} aria-hidden="true" />
            {origin}
          </Button>
        </div>
      </div>
      <header className="pr-overview-heading">
        <div className="pr-heading-row">
          <div className="pr-title-with-star">
            <h1 ref={heading} tabIndex={-1} title={label}>
              <GitBranch size={18} aria-hidden="true" className="subject-icon" />
              <span className="pr-title-text">{label}</span>
            </h1>
          </div>
          <div className="pr-heading-meta">
            <span className="pr-summary-context">
              <span className="local-workspace-repo">
                <FolderGit2 size={14} aria-hidden="true" />
                {target.repo}
              </span>
              {pr && <span>PR #{pr.number}</span>}
              <span className="local-workspace-path" title={target.path}>
                {target.path}
              </span>
              <span>{[summary || 'Up to date', ...states].join(' · ')}</span>
            </span>
          </div>
        </div>
      </header>
      <div className="pr-workspace-navigation">
        <div className="pr-overview-tabs" role="tablist" aria-label="Local work">
          <button role="tab" aria-selected="true" data-state="active" className="local-workspace-tab">
            <WorkspaceIcon tab="changes" />
            <span>Changes</span>
          </button>
        </div>
      </div>
      {notices}
      {body}
    </main>
  );
}
