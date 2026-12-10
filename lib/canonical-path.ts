import fs from 'node:fs';
import path from 'node:path';

/**
 * One spelling of a folder, for every place a worktree or clone path is compared or keyed (main process only): absolute,
 * with symlinks and Windows 8.3 short names (`RUNNER~1`) resolved through `realpath.native`, in the file system's own
 * case. A folder that does not exist (yet, or any more) keeps its resolved form.
 */
export function canonicalFolder(folder: string, realpath: (value: string) => string = fs.realpathSync.native): string {
  const resolved = path.resolve(folder);
  try {
    return realpath(resolved);
  } catch {
    return resolved;
  }
}

/** A comparison key for a canonical folder: lower-case on Windows, whose file systems ignore case. */
export const folderKey = (canonical: string, platform: NodeJS.Platform = process.platform) =>
  platform === 'win32' ? canonical.toLowerCase() : canonical;

/** Whether two folders are the same, however each is spelled. */
export const sameFolder = (a: string, b: string) => folderKey(canonicalFolder(a)) === folderKey(canonicalFolder(b));
