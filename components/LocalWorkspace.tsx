import { useEffect, useRef } from 'react';
import { ChevronLeft, FolderGit2, GitBranch } from 'lucide-react';
import { Button } from './ui/button';
import { worktreeLabel, worktreeStates, worktreeSummary, type LocalWorkSnapshot } from '../lib/local-work';
import type { LocalWorkTarget } from './LocalWorkNav';

/**
 * One worktree opened from Local work. Phase 1 shows where it is and its state; phase 2 opens its changes here as a
 * `local` review subject (docs/local-work.md).
 */
export function LocalWorkspace({
  target,
  snapshot,
  origin,
  onBack,
}: {
  target: LocalWorkTarget;
  snapshot: LocalWorkSnapshot | undefined;
  origin: string;
  onBack: () => void;
}) {
  const repo = snapshot?.repos.find((entry) => entry.repo.toLowerCase() === target.repo.toLowerCase());
  const worktree = repo?.worktrees.find((entry) => entry.path === target.path);
  const label = worktree ? worktreeLabel(worktree) : (target.path.split(/[\\/]/).pop() ?? target.path);
  const summary = worktree ? worktreeSummary(worktree) : '';
  const states = worktree ? worktreeStates(worktree) : [];
  const heading = useRef<HTMLHeadingElement>(null);
  // The reader lands on the worktree's name, as a PR's workspace lands on its title.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <main className="pr-summary-page local-workspace" data-local-workspace={target.path}>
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
              <span className="local-workspace-path" title={target.path}>
                {target.path}
              </span>
              <span>{[summary || 'Up to date', ...states].join(' · ')}</span>
            </span>
          </div>
        </div>
      </header>
      <div className="local-workspace-body">
        {worktree ? (
          <p className="changes-empty">Reviewing this worktree’s changes arrives in the next update.</p>
        ) : (
          <p className="changes-empty">This worktree is no longer listed. Choose another one under Local work.</p>
        )}
      </div>
    </main>
  );
}
