import type { PrChangeFile, PrFileContents } from '../../lib/pr-changes';
import { patchOf } from './syntax-scope';

/**
 * `?tree-symbols`: the Changes tree's symbol rows (Settings › Review, Beta; tests/tree-symbols-browser.ts). The PR
 * changes `src/symbols/store.ts`: a new import at the top, `flush` inside an unchanged class `Store`, `gone` removed and
 * `added` added. In the tree the file expands to Imports, then Store › flush, gone and added. It also changes
 * `src/symbols/tasks.ts`, right after it in the tree: `start` and `stop` change, for `n` to walk on into the next file;
 * `start`'s change calls `flush`, for a peek's callers.
 */
export const TREE_SYMBOLS_FILE = 'src/symbols/store.ts';
export const TREE_SYMBOLS_NEXT_FILE = 'src/symbols/tasks.ts';
/**
 * A function moved from one file to another, unchanged (#398): `parseHeader` leaves `src/zmoves/source.ts`, which also
 * changes `keep`, for `src/zmoves/target.ts`, added. One review item, the new copy; the old copy reads "Moved".
 */
export const TREE_SYMBOLS_MOVE_SOURCE = 'src/zmoves/source.ts';
export const TREE_SYMBOLS_MOVE_TARGET = 'src/zmoves/target.ts';
/** An added file with one function taller than the screen: V pages through it before it ticks it. */
export const TREE_SYMBOLS_LONG_FILE = 'src/zlong/report.ts';

const filler = Array.from({ length: 30 }, (_, i) => `export const pad${i} = ${i};`);
const before = [
  "import { a } from 'a';",
  '',
  'export class Store {',
  '  items = 1;',
  '  flush() {',
  '    return 1;',
  '  }',
  '  keep() {',
  '    return 2;',
  '  }',
  '}',
  '',
  ...filler,
  '',
  'export function gone() {',
  '  return 0;',
  '}',
];
const after = [
  "import { a } from 'a';",
  "import { b } from 'b';",
  '',
  'export class Store {',
  '  items = 1;',
  '  flush() {',
  '    return 2;',
  '  }',
  '  keep() {',
  '    return 2;',
  '  }',
  '}',
  '',
  ...filler,
  '',
  'export function added() {',
  '  if (Math.random()) return 3;',
  '  return 4;',
  '}',
];

const tasksBefore = ['export function start() {', '  return 1;', '}', '', ...filler.map((line) => line.replace('pad', 'wait')), '', 'export function stop() {', '  return 1;', '}'];
// start's change calls store.ts's flush, its one definition among the changed symbols: a peek at flush lists start. It
// calls `tall` too, which only `?symbol-links`'s src/zlinks/tall.ts defines: a link to a file not opened yet.
const tasksAfter = tasksBefore.map((line, index) => (line === '  return 1;' ? (index === 1 ? '  return new Store().flush() + tall();' : '  return 2;') : line));

const text = (lines: string[]) => `${lines.join('\n')}\n`;
const longAfter = ['export function report(rows: number[]): number {', '  let total = 0;', ...Array.from({ length: 80 }, (_, i) => `  total += rows[${i}] ?? ${i};`), '  return total;', '}'];
const parseHeader = [
  'export function parseHeader(line: string): { name: string; value: string } | undefined {',
  "  const index = line.indexOf(':');",
  '  if (index < 0) return undefined;',
  '  const name = line.slice(0, index).trim().toLowerCase();',
  '  const value = line.slice(index + 1).trim();',
  '  return name ? { name, value } : undefined;',
  '}',
];
const sourceBefore = ['export function keep(n: number) {', '  return n + 1;', '}', '', ...parseHeader, '', 'export const LIMIT = 10;'];
const sourceAfter = ['export function keep(n: number) {', '  return n + 2;', '}', '', 'export const LIMIT = 10;'];
const targetAfter = ['// Header parsing, moved here.', '', ...parseHeader];
const changed = (path: string, changeId: string, old: string[], next: string[], status: PrChangeFile['status'] = 'modified'): PrChangeFile => {
  const patch = patchOf(old, next);
  const lines = patch.split('\n');
  return {
    path,
    status,
    additions: lines.filter((line) => line.startsWith('+')).length,
    deletions: lines.filter((line) => line.startsWith('-')).length,
    changeId,
    patch,
  };
};
export const treeSymbolsFiles: PrChangeFile[] = [
  changed(TREE_SYMBOLS_FILE, 'tree-symbols-v1', before, after),
  changed(TREE_SYMBOLS_NEXT_FILE, 'tree-symbols-tasks-v1', tasksBefore, tasksAfter),
  changed(TREE_SYMBOLS_LONG_FILE, 'tree-symbols-long-v1', [], longAfter, 'added'),
  changed(TREE_SYMBOLS_MOVE_SOURCE, 'tree-symbols-move-source-v1', sourceBefore, sourceAfter),
  changed(TREE_SYMBOLS_MOVE_TARGET, 'tree-symbols-move-target-v1', [], targetAfter, 'added'),
];
/**
 * `?symbol-links` too (tests/tree-symbols-browser.ts): `src/zlinks/dup.ts` changes a second `start`, so the bare name
 * `start` is ambiguous and stays text, while `tasks.ts:start` and `dup.ts:start` link.
 */
export const SYMBOL_LINKS_DUP_FILE = 'src/zlinks/dup.ts';
const dupBefore = ['export function start() {', '  return 0;', '}'];
// For ⌘ in its diff, which underlines neither name: `runner.start()` calls a function as a member, and `added`, changed
// once in store.ts, is a local here that shadows it.
const dupAfter = ['export function start() {', '  const added = runner.start();', '  return added + 9;', '}'];
/**
 * A hunk taller than the screen whose every line changes, for ⌘ held in a split diff: `flush` near the top of its new
 * column must underline though its old column runs past the bottom.
 */
export const SYMBOL_LINKS_TALL_FILE = 'src/zlinks/tall.ts';
const tallBefore = ['export function tall() {', '  let total = 0;', ...Array.from({ length: 60 }, (_, i) => `  total += ${i};`), '  return total;', '}'];
const tallAfter = tallBefore.map((line, index) => (index === 2 ? '  total += new Store().flush();' : index > 2 && index < 62 ? `  total += ${index + 100};` : line));
export const symbolLinksFiles: PrChangeFile[] = [
  changed(SYMBOL_LINKS_DUP_FILE, 'symbol-links-dup-v1', dupBefore, dupAfter),
  changed(SYMBOL_LINKS_TALL_FILE, 'symbol-links-tall-v1', tallBefore, tallAfter),
];
const sides = (before: string[], after: string[]): PrFileContents => ({ before: { kind: 'text', content: text(before) }, after: { kind: 'text', content: text(after) } });
export const symbolLinksContents = (path: string): PrFileContents | undefined =>
  path === SYMBOL_LINKS_DUP_FILE ? sides(dupBefore, dupAfter) : path === SYMBOL_LINKS_TALL_FILE ? sides(tallBefore, tallAfter) : undefined;
/** The last hunk of store.ts, which holds `added`: the symbol-links explanation's one section shows it. */
export const treeSymbolsAddedHunk = () => {
  const patch = treeSymbolsFiles[0].patch ?? '';
  const [hunkHeader, ...lines] = patch.slice(patch.lastIndexOf('\n@@') + 1).split('\n');
  return { hunkHeader, content: lines.join('\n') };
};
/** The first hunk of tasks.ts, where `start` calls `flush`: the symbol-links section shows it too, for ⌘-click. */
export const treeSymbolsStartHunk = () => {
  const patch = treeSymbolsFiles[1].patch ?? '';
  const [hunkHeader, ...lines] = patch.slice(0, patch.indexOf('\n@@')).split('\n');
  return { hunkHeader, content: lines.join('\n') };
};
export function treeSymbolsContents(path: string): PrFileContents | undefined {
  const sides =
    path === TREE_SYMBOLS_FILE
      ? [before, after]
      : path === TREE_SYMBOLS_NEXT_FILE
        ? [tasksBefore, tasksAfter]
        : path === TREE_SYMBOLS_LONG_FILE
          ? [[], longAfter]
          : path === TREE_SYMBOLS_MOVE_SOURCE
            ? [sourceBefore, sourceAfter]
            : path === TREE_SYMBOLS_MOVE_TARGET
              ? [[], targetAfter]
              : undefined;
  return sides && { before: { kind: 'text', content: text(sides[0]) }, after: { kind: 'text', content: text(sides[1]) } };
}

/**
 * Local work (`?local-work&local-symbols`, tests/sidebar-browser.ts): store.ts in a worktree, as listed before and after
 * an edit on disk. The edit changes only `added`, so after it `flush` keeps its tick and `added` reads Changed, and its
 * lines changed since the reader viewed the file show purple.
 */
const editedAfter = after.map((line) => (line === '  return 4;' ? '  return 5;' : line));
export const localSymbolsFile = (edited: boolean): PrChangeFile => ({
  ...changed(TREE_SYMBOLS_FILE, edited ? 'local-store-v2' : 'local-store-v1', before, edited ? editedAfter : after),
  blobSha: (edited ? 'd' : 'c').repeat(40),
});
export const localSymbolsContents = (edited: boolean): PrFileContents => ({
  before: { kind: 'text', content: text(before) },
  after: { kind: 'text', content: text(edited ? editedAfter : after) },
});
