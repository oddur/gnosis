/**
 * A section's file list folds into one line once it is long: "18 files in services/seed-api/src". Lists this short
 * or shorter stay open, because a summary of two files says less than the two paths.
 */
export const OPEN_FILE_LIST_LIMIT = 3;

/** The deepest directory every path sits in, without a trailing slash; '' when they share none. */
export function commonDirectory(paths: readonly string[]): string {
  if (!paths.length) return '';
  const split = paths.map((path) => path.split('/').slice(0, -1));
  const first = split[0];
  let depth = 0;
  while (depth < first.length && split.every((parts) => parts[depth] === first[depth])) depth++;
  return first.slice(0, depth).join('/');
}

/** A path as it reads under its list's shared directory; the full path when nothing is shared. */
export function pathUnder(directory: string, path: string): string {
  return directory && path.startsWith(`${directory}/`) ? path.slice(directory.length + 1) : path;
}

/** The folded list's one line: how many files and, when they share one, the directory they are in. */
export function fileListSummary(paths: readonly string[]): string {
  const count = `${paths.length.toLocaleString()} ${paths.length === 1 ? 'file' : 'files'}`;
  const directory = commonDirectory(paths);
  return directory ? `${count} in ${directory}` : count;
}
