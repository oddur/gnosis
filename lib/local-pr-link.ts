/**
 * The PR link (docs/local-work.md, phase 3): a worktree whose branch has an open PR is one subject with the PR. The
 * PR's rows carry a quiet badge of the local work not on GitHub yet, and the PR gets a Worktree tab with the worktree's
 * Local branch and Uncommitted scopes; its Changes tab is always the PR as GitHub has it. Pure and renderer-safe.
 */
import { openPrForBranch, type LocalScope } from './local-work-base';
import { uncommittedCount, type LocalWorkSnapshot, type LocalWorktree } from './local-work';
import { changeContentKey, type PrChanges } from './pr-changes';
import type { ReviewMember } from './workbench';

/**
 * The scope kept for a PR tab: `branch` and `uncommitted` are the Worktree tab's scopes. `pr` (a tab saved before the
 * Worktree tab) shows as `branch` there.
 */
export type PrScope = 'pr' | LocalScope;
export const PR_SCOPES: readonly PrScope[] = ['pr', 'branch', 'uncommitted'];
export const isLocalScope = (value: unknown): value is LocalScope => value === 'branch' || value === 'uncommitted';

/** The worktree a PR's head branch is checked out in. */
export interface PrWorktreeLink {
  /** The clone's repository, as Local work lists it. */
  repo: string;
  path: string;
  worktree: LocalWorktree;
  /** "3 unpushed · 2 uncommitted": the work not on GitHub yet, or '' when the worktree matches the PR. */
  badge: string;
}

type LinkedPr = Pick<
  ReviewMember,
  | 'url'
  | 'number'
  | 'repo'
  | 'headRepo'
  | 'headBranch'
  | 'baseBranch'
  | 'baseSha'
  | 'headSha'
  | 'state'
  | 'merged'
  | 'updatedAt'
>;

/**
 * Local work the PR does not have, in the sidebar's words. Unpushed is HEAD ahead of the upstream. A branch with no
 * upstream has no count: its HEAD is either the PR's head (nothing unpushed) or "not at PR head", since the commits
 * ahead of the default branch are mostly the PR's own.
 */
export function prLocalBadge(
  worktree: LocalWorktree,
  pr: Pick<ReviewMember, 'headSha'> & Partial<Pick<ReviewMember, 'headBranch'>>,
  remote?: string
): string {
  const parts: string[] = [];
  const head = worktree.status?.oid ?? worktree.head;
  // The upstream's ahead count is unpushed only when the upstream is the PR's head branch. A branch that tracks
  // another one (say origin/main) and pushes to origin/feat is compared with the PR's head commit instead.
  const tracksPrHead =
    !!worktree.status?.upstream &&
    (!remote || !pr.headBranch || worktree.status.upstream === `${remote}/${pr.headBranch}`);
  if (tracksPrHead) {
    if (worktree.status?.ahead) parts.push(`${worktree.status.ahead} unpushed`);
  } else if (head && pr.headSha && head !== pr.headSha) parts.push('not at PR head');
  const uncommitted = uncommittedCount(worktree);
  if (uncommitted) parts.push(`${uncommitted} uncommitted`);
  if (worktree.status?.conflicted) parts.push(`${worktree.status.conflicted} conflicted`);
  return parts.join(' · ');
}

/**
 * Each open PR whose head branch is checked out in a linked clone's worktree (`openPrForBranch`), by PR url. The
 * status pass does not read where each branch pushes, so only a PR whose head repository is the clone's own links
 * (a clone of the fork the PR comes from, or a same-repository PR); a branch that pushes to another fork does not.
 * A branch Open in worktree made for a PR (`LocalWorktree.pr`) links to that PR whatever its head repository.
 * Prunable, detached and unreadable worktrees link nothing. When two worktrees hold the same PR's branch (two
 * clones), the one with local work wins.
 */
export function linkPrWorktrees(
  snapshot: LocalWorkSnapshot | undefined,
  known: readonly LinkedPr[]
): Map<string, PrWorktreeLink> {
  const links = new Map<string, PrWorktreeLink>();
  if (!snapshot || !known.length) return links;
  for (const repo of snapshot.repos) {
    for (const worktree of repo.worktrees) {
      if (worktree.prunable !== undefined || worktree.detached || worktree.error) continue;
      // A branch Open in worktree made names its PR, so a fork PR checked out in the upstream clone links too.
      const marked = worktree.pr ? known.find((pr) => pr.url === worktree.pr && pr.state === 'open' && !pr.merged) : undefined;
      const pr = marked ?? openPrForBranch(known, repo.repo, worktree.branch ?? worktree.status?.branch);
      if (!pr) continue;
      const link = { repo: repo.repo, path: worktree.path, worktree, badge: prLocalBadge(worktree, pr, repo.remote) };
      const held = links.get(pr.url);
      if (!held || (!held.badge && link.badge)) links.set(pr.url, link);
    }
  }
  return links;
}

/** The PR link of the worktree at this path, for the sidebar's worktree row. */
export function linkedPrForWorktree(
  links: ReadonlyMap<string, PrWorktreeLink>,
  repo: string,
  path: string
): string | undefined {
  for (const [url, link] of links) if (link.path === path && link.repo.toLowerCase() === repo.toLowerCase()) return url;
  return undefined;
}

/**
 * The scope a PR's Changes shows. A tab keeps one scope for the subject it shows; another PR, or a PR whose worktree
 * is gone, shows the PR scope.
 */
export function shownScope(
  state: { subjectId: string; scope: PrScope } | undefined,
  subjectId: string | undefined,
  linked: boolean
): PrScope {
  if (!linked || !state || state.subjectId !== subjectId) return 'pr';
  return state.scope;
}

/**
 * Local files that read exactly as the PR shows them share its Viewed marks: same path, status and old path, the
 * same base commit (the local diff starts at the PR's merge base), and the working tree's content hash equal to the
 * PR head's blob. Returns the PR's content key for each such path; any doubt keeps the local key (fail closed).
 */
export function sharedViewedKeys(
  local: PrChanges & { local: { from: string } },
  pr: PrChanges | undefined
): Map<string, string> {
  const shared = new Map<string, string>();
  if (!pr || pr.comparison || pr.stackComparison) return shared;
  const full = (sha: string | undefined) => !!sha && /^[a-f\d]{40}$/i.test(sha);
  if (!full(local.local.from) || local.local.from.toLowerCase() !== pr.comparisonBase.toLowerCase()) return shared;
  const files = new Map(pr.files.map((file) => [file.path, file]));
  for (const file of local.files) {
    const theirs = files.get(file.path);
    if (
      !theirs ||
      theirs.status !== file.status ||
      (theirs.previousPath ?? '') !== (file.previousPath ?? '') ||
      !full(theirs.blobSha) ||
      theirs.blobSha?.toLowerCase() !== file.blobSha?.toLowerCase()
    )
      continue;
    shared.set(file.path, changeContentKey(pr.url, theirs.path, theirs.changeId));
  }
  return shared;
}

/**
 * The worktree that holds a PR's branch whatever the PR's state, for a merged or closed PR's "Remove worktree" and for
 * Clean up merged: the branch Open in worktree made for it, else its head branch in a clone of its head repository.
 */
export function worktreeForPr(
  snapshot: LocalWorkSnapshot | undefined,
  pr: Pick<ReviewMember, 'url' | 'repo' | 'headRepo' | 'headBranch'>
): { repo: string; worktree: LocalWorktree } | undefined {
  if (!snapshot) return undefined;
  const head = (pr.headRepo || pr.repo).toLowerCase();
  for (const pass of ['marked', 'branch'] as const)
    for (const repo of snapshot.repos)
      for (const worktree of repo.worktrees) {
        if (worktree.prunable !== undefined || worktree.detached || worktree.main) continue;
        if (pass === 'marked' ? worktree.pr === pr.url : !worktree.pr && repo.repo.toLowerCase() === head && (worktree.branch ?? worktree.status?.branch) === pr.headBranch)
          return { repo: repo.repo, worktree };
      }
  return undefined;
}
