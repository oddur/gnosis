// Tiny zero-dependency helper so renderer code can check for local-review
// URLs without pulling `lib/localGit.ts` (and its Node-only `util.promisify`
// / `child_process` imports) into the browser bundle graph.

export function isLocalUrl(url: string): boolean {
  return url.startsWith('local:');
}

/**
 * A worktree opened as a `local` review subject (docs/local-work.md): `local:<absolute path>#worktree`. One url for
 * both scopes, so a file whose diff reads the same in Branch and Uncommitted shares its Viewed mark. Not a
 * `base..head` range: `parseLocalUrl` (lib/localGit.ts) rejects it, and main routes these urls to Local work.
 */
const WORKTREE_SUFFIX = '#worktree';
export const worktreeUrl = (path: string) => `local:${path}${WORKTREE_SUFFIX}`;
export const isWorktreeUrl = (url: unknown): url is string =>
  typeof url === 'string' &&
  url.startsWith('local:') &&
  url.endsWith(WORKTREE_SUFFIX) &&
  url.length > 'local:'.length + WORKTREE_SUFFIX.length;
export const worktreePath = (url: string) => url.slice('local:'.length, -WORKTREE_SUFFIX.length);
