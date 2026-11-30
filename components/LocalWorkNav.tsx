import { useId, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Copy,
  EyeOff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  Link2,
  Lock,
  RefreshCw,
} from 'lucide-react';
import {
  groupWorktrees,
  reposWithoutClone,
  worktreeLabel,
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
  setWorktreeHidden,
  showHiddenWorktrees,
  useHiddenWorktrees,
  useSessionToggle,
} from '../lib/use-local-work';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu';
import { toast } from './ui/toast';

export interface LocalWorkTarget {
  repo: string;
  path: string;
}

/**
 * The "Local work" sidebar section (docs/local-work.md): each repository with a linked clone, its worktrees nested.
 * Work in progress (uncommitted or unpushed) is listed first; clean worktrees fold under "N up to date". A worktree's
 * menu hides it; Git's prunable worktrees (folder gone) never show.
 */
export function LocalWorkNav({
  snapshot,
  watchedRepos,
  current,
  onOpen,
  onLinkClone,
}: {
  snapshot: LocalWorkSnapshot | undefined;
  watchedRepos: readonly string[];
  /** The path of the worktree on screen, marked as the current destination. */
  current?: string;
  onOpen: (target: LocalWorkTarget) => void;
  onLinkClone: () => void;
}) {
  const hidden = useHiddenWorktrees();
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
          current={current}
          onOpen={onOpen}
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
  current,
  onOpen,
}: {
  repo: LocalWorkRepo;
  name: string;
  hidden: ReadonlySet<string>;
  current?: string;
  onOpen: (target: LocalWorkTarget) => void;
}) {
  const groups = groupWorktrees(repo.repo, repo.worktrees, hidden);
  const [cleanOpen, setCleanOpen] = useSessionToggle(`local-work-clean:${repo.repo}`);
  const cleanId = useId();
  const row = (worktree: LocalWorktree) => (
    <WorktreeRow
      key={worktree.path}
      repo={repo.repo}
      worktree={worktree}
      current={worktree.path === current}
      onOpen={onOpen}
    />
  );
  return (
    <section className="local-work-repo" aria-label={repo.repo}>
      <div className="local-work-repo-heading" title={`${repo.repo} · ${repo.clonePath}`}>
        <FolderGit2 size={13} aria-hidden="true" />
        <span className="sidebar-label">{name}</span>
      </div>
      {repo.error ? (
        <p className="local-work-error" role="status" title={repo.error}>
          Can’t read this clone. {repo.error}
        </p>
      ) : (
        <>
          {groups.active.map(row)}
          {groups.clean.length > 0 && (
            <>
              <button
                className="local-work-clean-toggle"
                aria-expanded={cleanOpen}
                aria-controls={cleanId}
                onClick={() => setCleanOpen(!cleanOpen)}
              >
                <ChevronRight size={12} aria-hidden="true" />
                <span className="sidebar-label">{groups.clean.length} up to date</span>
              </button>
              <div id={cleanId} className="local-work-clean" hidden={!cleanOpen}>
                {groups.clean.map(row)}
              </div>
            </>
          )}
          {groups.hidden > 0 && (
            <button
              className="local-work-hidden"
              title="Show the worktrees you hid in this repository"
              onClick={() => showHiddenWorktrees(repo.repo)}
            >
              <span className="sidebar-label">{groups.hidden} hidden · Show</span>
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
          {!groups.active.length && !groups.clean.length && !groups.hidden && (
            <p className="local-work-empty">No worktrees.</p>
          )}
        </>
      )}
    </section>
  );
}

function WorktreeRow({
  repo,
  worktree,
  current,
  onOpen,
}: {
  repo: string;
  worktree: LocalWorktree;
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
  const label = worktreeLabel(worktree);
  const summary = worktreeSummary(worktree);
  const states = worktreeStates(worktree);
  const unpushed = unpushedCount(worktree) ?? 0;
  const dirty = uncommittedCount(worktree) > 0;
  const Icon = worktree.locked !== undefined ? Lock : worktree.detached ? GitCommitHorizontal : GitBranch;
  const detail = [summary || 'Up to date', ...states, worktree.error, worktree.path].filter(Boolean).join(' · ');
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
            aria-label={`${label}${summary ? `, ${summary}` : ', up to date'}${states.length ? `, ${states.join(', ')}` : ''}`}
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
        <span className="sidebar-label">{label}</span>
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
