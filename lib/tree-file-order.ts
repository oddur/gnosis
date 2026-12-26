import { prepareFileTreeInput, type FileTreeSortEntry } from '@pierre/trees';

/**
 * The folder that lockfiles and generated files go into when Lockfiles and generated files is on (lib/noise-switches.ts):
 * a top-level folder of the file tree that always comes last, so the files the reviewer reads come first.
 */
export const SET_ASIDE_FOLDER = 'Lockfiles and generated';
export const isSetAside = (key: string) => key.startsWith(`${SET_ASIDE_FOLDER}/`);

const DIGITS = /(\d+)/;
/** A name's natural order: case left out, numbers by value ("file2" before "file10"). */
function compareNames(left: string, right: string): number {
  const a = left.toLowerCase().split(DIGITS),
    b = right.toLowerCase().split(DIGITS);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    // Split by a capturing group: odd parts are digits.
    if (i % 2 === 1) return Number(a[i]) - Number(b[i]) || (a[i] < b[i] ? -1 : 1);
    return a[i] < b[i] ? -1 : 1;
  }
  if (a.length !== b.length) return a.length - b.length;
  return left === right ? 0 : left < right ? -1 : 1;
}

/**
 * The file tree's order: the set-aside folder last, then, level by level, folders before files and names in natural
 * order, as the tree orders them by default.
 */
export function treeCompare(left: Pick<FileTreeSortEntry, 'segments' | 'isDirectory'>, right: Pick<FileTreeSortEntry, 'segments' | 'isDirectory'>): number {
  const leftAside = left.segments[0] === SET_ASIDE_FOLDER && left.segments.length > 1,
    rightAside = right.segments[0] === SET_ASIDE_FOLDER && right.segments.length > 1;
  if (leftAside !== rightAside) return leftAside ? 1 : -1;
  const depth = Math.min(left.segments.length, right.segments.length);
  for (let i = 0; i < depth; i++) {
    if (left.segments[i] === right.segments[i]) continue;
    const leftFolder = i < left.segments.length - 1 || left.isDirectory,
      rightFolder = i < right.segments.length - 1 || right.isDirectory;
    if (leftFolder !== rightFolder) return leftFolder ? -1 : 1;
    return compareNames(left.segments[i], right.segments[i]);
  }
  if (left.segments.length !== right.segments.length) return left.segments.length - right.segments.length;
  if (left.isDirectory === right.isDirectory) return 0;
  return left.isDirectory ? -1 : 1;
}

/** Orders items as ChangesFileTree shows them, so the diff stream follows the tree top to bottom. */
export function inTreeOrder<T>(items: readonly T[], path: (item: T) => string): T[] {
  const rank = new Map(prepareFileTreeInput(items.map(path), { sort: treeCompare }).paths.map((value, index) => [value, index]));
  return [...items].sort((a, b) => (rank.get(path(a)) ?? 0) - (rank.get(path(b)) ?? 0));
}
