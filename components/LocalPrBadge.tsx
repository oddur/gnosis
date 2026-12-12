import { createContext, useContext } from 'react';
import { GitBranch } from 'lucide-react';
import type { PrWorktreeLink } from '../lib/local-pr-link';

/** The PRs whose branch is checked out in a linked clone, by PR url, and how to open one in its local scope. */
export interface LocalPrLinks {
  links: ReadonlyMap<string, PrWorktreeLink>;
  open: (url: string) => void;
}
export const LocalPrLinksContext = createContext<LocalPrLinks | undefined>(undefined);
/**
 * The same links behind a ref that never changes: menus read the current links when they open, so a status pass does
 * not re-render every row that has a menu (Open in worktree, docs/local-work.md).
 */
export const LocalPrLinksRefContext = createContext<{ readonly current: LocalPrLinks | undefined } | undefined>(undefined);

/**
 * A PR row's local badge (docs/local-work.md, phase 3): the work in its worktree that GitHub does not have yet, "3
 * unpushed · 2 uncommitted". Nothing when the worktree matches the PR. It opens the PR's Changes in the local branch
 * scope. Only this badge reads the links, so a status pass re-renders badges, not rows.
 */
export function LocalPrBadge({ url }: { url: string }) {
  const context = useContext(LocalPrLinksContext);
  const link = context?.links.get(url);
  if (!context || !link?.badge) return null;
  return (
    <button
      type="button"
      className="local-pr-badge"
      data-local-pr-badge={url}
      title={`Local work in ${link.path}. Open the local branch`}
      aria-label={`Local work: ${link.badge}. Open the local branch`}
      onClick={(event) => {
        event.stopPropagation();
        context.open(url);
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <GitBranch size={12} aria-hidden="true" />
      <span>{link.badge}</span>
    </button>
  );
}
