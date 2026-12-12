import { useId, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Copy,
  EyeOff,
  FolderGit2,
  FolderMinus,
  GitBranch,
  GitCommitHorizontal,
  Link2,
  Lock,
  RefreshCw,
} from 'lucide-react';
import {
  listWorktrees,
  reposWithoutClone,
  worktreeFolderLabel,
  worktreeStates,
  worktreeSummary,
  unpushedCount,
  uncommittedCount,
  type LocalWorkRepo,
  type LocalWorkSnapshot,
  type LocalWorktree,
} from '../lib/local-work';
import {
  refreshLocalWork,
  setRepoCollapsed,
  setShowIgnored,
  setWorktreeHidden,
  showHiddenWorktrees,
  useCollapsedRepos,
  useHiddenWorktrees,
  useSessionToggle,
  useShowIgnored,
} from '../lib/use-local-work';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu';
import { toast } from './ui/toast';
import { CleanupMergedDialog, type CleanupCandidate } from './WorktreeRemoveDialog';
import { cleanAndPushed, requestWorktreeRemoval } from '../lib/pr-worktree';
import type { ReviewMember } from '../lib/workbench';

export interface LocalWorkTarget {
  repo: string;
  path: string;
}

/**
 * The "Local work" sidebar section (docs/local-work.md): each repository with a linked clone, its worktrees nested and
 * named by folder. The 5 most recently active show; the rest, and every detached worktree, fold under "N more".
 * Worktrees whose folder the clone ignores are left out until "N ignored · Show". A worktree's menu hides it; Git's
 * prunable worktrees (folder gone) never show. The open worktree always shows. A repository's heading collapses and
 * expands it (saved per repository on this computer, shared by every window); a collapsed one still shows the open
 * worktree. The rail's picker and the narrow layout render this same section, so they follow the same choice.
 */
export function LocalWorkNav({
  snapshot,
  watchedRepos,
  onOpen,
  onLinkClone,
  open,
  knownPrs,
}: {
  /** The worktree open in the workspace, if any: it always shows. */
  open?: string;
  /** PRs the workbench knows, for Clean up merged… (worktrees Open in worktree made name their PR themselves). */
  knownPrs?: readonly ReviewMember[];
  snapshot: LocalWorkSnapshot | undefined;
  watchedRepos: readonly string[];
  onOpen: (target: LocalWorkTarget) => void;
  onLinkClone: () => void;
}) {
  const hidden = useHiddenWorktrees();
  const showIgnored = useShowIgnored();
  const collapsed = useCollapsedRepos();
  const repos = snapshot?.repos ?? [];
  const unlinked = reposWithoutClone(watchedRepos, repos);
  const short = shortNames(repos.map((repo) => repo.repo));
  return (
    <div className="local-work-nav" data-local-work>
      {repos.map((repo) => (
        <LocalWorkRepoGroup
          key={repo.repo}
          repo={repo}
          name={short.get(repo.repo) ?? repo.repo}
          hidden={hidden}
          showIgnored={showIgnored.has(repo.repo.toLowerCase())}
          collapsed={collapsed.has(repo.repo.toLowerCase())}
          open={open}
          onOpen={onOpen}
          knownPrs={knownPrs}
        />
      ))}
      {(unlinked.length > 0 || !repos.length) && (
        <button
          className="local-work-link"
          title={
            unlinked.length
              ? `Link a clone to review local branches before you push. No clone yet: ${unlinked.join(', ')}`
              : 'Link a clone to review local branches before you push'
          }
          onClick={onLinkClone}
        >
          <Link2 size={14} aria-hidden="true" />
          <span className="sidebar-label">Link a clone…</span>
        </button>
      )}
    </div>
  );
}

/** Repository names without their owner, unless two share one. */
function shortNames(repos: string[]) {
  const counts = new Map<string, number>();
  for (const repo of repos) {
    const name = repo.split('/').pop() ?? repo;
    counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
  }
  return new Map(
    repos.map((repo) => {
      const name = repo.split('/').pop() ?? repo;
      return [repo, (counts.get(name.toLowerCase()) ?? 0) > 1 ? repo : name];
    })
  );
}

function LocalWorkRepoGroup({
  repo,
  name,
  hidden,
  showIgnored,
  collapsed,
  open,
  onOpen,
  knownPrs,
}: {
  knownPrs?: readonly ReviewMember[];
  repo: LocalWorkRepo;
  name: string;
  hidden: ReadonlySet<string>;
  showIgnored: boolean;
  /** The reader folded this repository: only the open worktree, if it is here, still shows. */
  collapsed: boolean;
  open?: string;
  onOpen: (target: LocalWorkTarget) => void;
}) {
  const list = listWorktrees(repo.repo, repo.worktrees, { hidden, showIgnored, open, clonePath: repo.clonePath });
  const ignoredCount = showIgnored
    ? repo.worktrees.filter((w) => w.ignored && w.prunable === undefined).length
    : list.ignored;
  const [moreOpen, setMoreOpen] = useSessionToggle(`local-work-more:${repo.repo}`);
  const moreId = useId();
  const bodyId = useId();
  const listed = list.recent.length + list.more.length;
  const current = collapsed ? repo.worktrees.find((worktree) => worktree.path === open) : undefined;
  const row = (worktree: LocalWorktree) => (
    <WorktreeRow
      key={worktree.path}
      repo={repo.repo}
      clonePath={repo.clonePath}
      worktree={worktree}
      current={worktree.path === open}
      onOpen={onOpen}
    />
  );
  return (
    <section
      className="local-work-repo"
      aria-label={repo.repo}
      data-local-repo={repo.repo}
      data-collapsed={collapsed || undefined}
    >
      <button
        className="local-work-repo-heading"
        aria-expanded={!collapsed}
        aria-controls={bodyId}
        title={`${repo.repo} · ${repo.clonePath}`}
        onClick={() => setRepoCollapsed(repo.repo, !collapsed)}
        onKeyDown={(event) => {
          // As a tree's row: Left folds the repository, Right opens it. With a modifier (Alt+Left goes back) the keys
          // are not this row's.
          if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
          if (event.key === 'ArrowLeft' && !collapsed) setRepoCollapsed(repo.repo, true);
          else if (event.key === 'ArrowRight' && collapsed) setRepoCollapsed(repo.repo, false);
          else return;
          event.preventDefault();
        }}
      >
        <ChevronRight size={12} aria-hidden="true" className="local-work-repo-chevron" />
        <FolderGit2 size={13} aria-hidden="true" />
        <span className="sidebar-label">{name}</span>
        {collapsed && listed > 0 && (
          <span className="local-work-repo-count" aria-label={`${listed} ${listed === 1 ? 'worktree' : 'worktrees'}`}>
            {listed}
          </span>
        )}
      </button>
      {collapsed ? (
        <div id={bodyId} className="local-work-repo-body">
          {current && row(current)}
        </div>
      ) : (
        <div id={bodyId} className="local-work-repo-body">
          {repo.error ? (
            <p className="local-work-error" role="status" title={repo.error}>
              Can’t read this clone. {repo.error}
            </p>
          ) : (
            <>
              {list.recent.map(row)}
              {list.more.length > 0 && (
                <>
                  <div id={moreId} className="local-work-more" hidden={!moreOpen}>
                    {list.more.map(row)}
                  </div>
                  <button
                    className="local-work-more-toggle"
                    aria-expanded={moreOpen}
                    aria-controls={moreId}
                    title={moreOpen ? undefined : 'Older and detached worktrees'}
                    onClick={() => setMoreOpen(!moreOpen)}
                  >
                    <ChevronRight size={12} aria-hidden="true" />
                    <span className="sidebar-label">{moreOpen ? 'Show fewer' : `${list.more.length} more`}</span>
                  </button>
                </>
              )}
              {ignoredCount > 0 && (
                <button
                  className="local-work-hidden local-work-ignored"
                  aria-pressed={showIgnored}
                  title={
                    showIgnored
                      ? 'Hide worktrees whose folder this clone’s .gitignore ignores'
                      : 'Worktrees whose folder this clone’s .gitignore ignores, such as .claude/worktrees'
                  }
                  onClick={() => setShowIgnored(repo.repo, !showIgnored)}
                >
                  <span className="sidebar-label">
                    {showIgnored ? `Hide ${ignoredCount} ignored` : `${ignoredCount} ignored · Show`}
                  </span>
                </button>
              )}
              {list.hidden > 0 && (
                <button
                  className="local-work-hidden"
                  title="Show the worktrees you hid in this repository"
                  onClick={() => showHiddenWorktrees(repo.repo)}
                >
                  <span className="sidebar-label">{list.hidden} hidden · Show</span>
                </button>
              )}
              {repo.fetchError && (
                <button
                  className="local-work-hidden local-work-fetch-error"
                  title={`Couldn’t fetch ${repo.defaultBranch ?? repo.remote}: ${repo.fetchError}`}
                  onClick={() => void refreshLocalWork('manual')}
                >
                  <span className="sidebar-label">Couldn’t fetch {repo.remote} · Retry</span>
                </button>
              )}
              {!list.recent.length && !list.more.length && !list.hidden && !ignoredCount && (
                <p className="local-work-empty">No worktrees.</p>
              )}
              <CleanupMerged repo={repo} knownPrs={knownPrs} />
            </>
          )}
        </div>
      )}
    </section>
  );
}

function WorktreeRow({
  repo,
  clonePath,
  worktree,
  current,
  onOpen,
}: {
  repo: string;
  clonePath: string;
  worktree: LocalWorktree;
  /** The worktree on screen: the current destination. */
  current: boolean;
  onOpen: (target: LocalWorkTarget) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  // Inside the narrow layout's modal sidebar popover, the menu must render in it to take clicks and focus.
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const open = (value: boolean) => {
    setContainer(button.current?.closest<HTMLElement>('.sidebar-popup') ?? null);
    setMenuOpen(value);
  };
  const button = useRef<HTMLButtonElement>(null);
  // Named by folder: agents' worktrees often share branch-like names. The branch is the quiet second label.
  const label = worktreeFolderLabel(worktree.path, clonePath);
  const branch = worktree.branch ?? worktree.status?.branch;
  const summary = worktreeSummary(worktree);
  const states = worktreeStates(worktree);
  const unpushed = unpushedCount(worktree) ?? 0;
  const dirty = uncommittedCount(worktree) > 0;
  const Icon = worktree.locked !== undefined ? Lock : worktree.detached ? GitCommitHorizontal : GitBranch;
  const detail = [worktree.path, branch, summary || 'Up to date', ...states, worktree.error]
    .filter(Boolean)
    .join(' · ');
  return (
    <ContextMenu open={menuOpen} onOpenChange={open}>
      <ContextMenuTrigger
        render={
          <button
            ref={button}
            data-sidebar-destination
            data-local-worktree={worktree.path}
            className={`local-work-worktree${current ? ' active' : ''}`}
            aria-current={current ? 'page' : undefined}
            aria-label={`${label}${branch ? `, branch ${branch}` : ''}${summary ? `, ${summary}` : ', up to date'}${states.length ? `, ${states.join(', ')}` : ''}`}
            title={detail}
            onClick={() => onOpen({ repo, path: worktree.path })}
            onKeyDown={(event) => {
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault();
                open(true);
              }
            }}
          />
        }
      >
        <Icon size={14} aria-hidden="true" />
        <span className="sidebar-label local-work-names">
          <span className="local-work-folder">
            {label.includes('/') && (
              <span className="local-work-folder-parent">{label.slice(0, label.lastIndexOf('/') + 1)}</span>
            )}
            <span className="local-work-folder-name">{label.slice(label.lastIndexOf('/') + 1)}</span>
          </span>
          {branch && branch !== label.split('/').pop() && <span className="local-work-branch">{branch}</span>}
        </span>
        {states.length > 0 && <span className="local-work-state">{states[0]}</span>}
        {unpushed > 0 && (
          <span className="local-work-ahead" aria-hidden="true">
            <ArrowUp size={11} />
            {unpushed}
          </span>
        )}
        {dirty && <span className="local-work-dirty" aria-hidden="true" />}
      </ContextMenuTrigger>
      <ContextMenuContent
        container={container ?? undefined}
        aria-label={`Actions for ${label}`}
        finalFocus={() => button.current}
      >
        <div className="local-work-menu-path" title={worktree.path}>
          {worktree.path}
        </div>
        <ContextMenuItem
          className="entry-menu-item"
          onClick={() => {
            void navigator.clipboard
              .writeText(worktree.path)
              .then(() => toast.add({ title: 'Path copied' }))
              .catch(() => toast.add({ title: 'Could not copy the path' }));
          }}
        >
          <Copy size={15} />
          Copy path
        </ContextMenuItem>
        <ContextMenuItem className="entry-menu-item" onClick={() => setWorktreeHidden(repo, worktree.path, true)}>
          <EyeOff size={15} />
          Hide worktree
        </ContextMenuItem>
        {!worktree.main && worktree.prunable === undefined && (
          <ContextMenuItem
            className="entry-menu-item"
            onClick={() => requestWorktreeRemoval({ repo, path: worktree.path, ...(branch ? { branch } : {}) })}
          >
            <FolderMinus size={15} />
            Remove worktree…
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The section header's Refresh: main fetches the default branches on this one. */
export function LocalWorkRefresh({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) {
  return (
    <button
      className="local-work-refresh"
      aria-label="Refresh local work"
      title="Refresh local work"
      aria-busy={refreshing || undefined}
      disabled={refreshing}
      onClick={onRefresh}
    >
      <RefreshCw size={12} aria-hidden="true" className={refreshing ? 'animate-spin' : undefined} />
    </button>
  );
}

/** The worktrees that may have a merged or closed PR: the ones Open in worktree made, and branches of closed PRs known. */
function cleanupLeads(repo: LocalWorkRepo, knownPrs: readonly ReviewMember[] | undefined) {
  return repo.worktrees.flatMap((worktree) => {
    if (worktree.main || worktree.detached || worktree.prunable !== undefined) return [];
    const branch = worktree.branch ?? worktree.status?.branch;
    const known = worktree.pr
      ? knownPrs?.find((pr) => pr.url === worktree.pr)
      : knownPrs?.find(
          (pr) => pr.headBranch === branch && (pr.headRepo || pr.repo).toLowerCase() === repo.repo.toLowerCase() && (pr.merged || pr.state === 'closed')
        );
    // A PR the workbench holds open is not a lead; one it does not hold is asked of GitHub when the dialog opens.
    if ((!worktree.pr && !known) || (known && known.state === 'open' && !known.merged)) return [];
    return [{ worktree, url: worktree.pr ?? known?.url ?? '', known }];
  });
}

/**
 * Clean up merged… (docs/local-work.md, "Open in worktree"): the repository's worktrees whose PR merged or closed, as a
 * checklist. Each PR's state is asked of GitHub when the dialog opens; nothing is removed until the reader confirms.
 */
function CleanupMerged({ repo, knownPrs }: { repo: LocalWorkRepo; knownPrs?: readonly ReviewMember[] }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [candidates, setCandidates] = useState<CleanupCandidate[]>([]);
  const leads = cleanupLeads(repo, knownPrs);
  // Kept while its dialog is open: a removal in it can empty the leads mid-run.
  if (!leads.length && !open) return null;
  const start = () => {
    setOpen(true);
    setLoading(true);
    setCandidates([]);
    void Promise.all(
      leads.map(async ({ worktree, url, known }): Promise<CleanupCandidate | undefined> => {
        let state: 'open' | 'merged' | 'closed' | undefined = known ? (known.merged ? 'merged' : known.state === 'closed' ? 'closed' : 'open') : undefined;
        let headSha = known?.headSha;
        // A PR the workbench does not hold, or one it holds open: GitHub says what it is now.
        if (!known || state === 'open')
          try {
            const read = await window.electronAPI.getPrState(url);
            state = read.prState;
            headSha = read.headSha;
          } catch {
            return undefined;
          }
        if (state !== 'merged' && state !== 'closed') return undefined;
        const number = Number(/\/pull\/(\d+)/.exec(url)?.[1] ?? 0);
        return {
          repo: repo.repo,
          path: worktree.path,
          ...(worktree.branch ? { branch: worktree.branch } : {}),
          pr: { url, number, state, ...(known?.title ? { title: known.title } : {}), ...(headSha ? { headSha } : {}) },
          ready: cleanAndPushed(worktree, headSha),
        };
      })
    )
      .then((found) => setCandidates(found.filter((entry): entry is CleanupCandidate => !!entry)))
      .finally(() => setLoading(false));
  };
  return (
    <>
      <button
        className="local-work-hidden local-work-cleanup"
        title="Remove worktrees whose PR merged or closed, after you choose them"
        data-local-work-cleanup={repo.repo}
        onClick={start}
      >
        <span className="sidebar-label">Clean up merged…</span>
      </button>
      {open && <CleanupMergedDialog candidates={candidates} loading={loading} onClose={() => setOpen(false)} />}
    </>
  );
}
