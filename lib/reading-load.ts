import { blockKey, hidden, type NoiseBlock } from './semantic-noise';
import { movedLineKeys } from './moved-symbols-view';
import type { KeptDiff } from './diff-file-memory';
import { blockSwitches, leadSwitch, runLabel, switchesLabel, type BlockSwitch, type NoiseSwitch, type NoiseSwitches } from './noise-switches';

/**
 * Lines to read: the changed lines a reviewer must read in a PR under the noise switches, and the ledger of what the
 * switches hide and why. Pure, so the Changes toolbar, the Explanation and the dev script (scripts/noise-reduction-
 * metric.ts) count the same way.
 *
 * A changed line is an added or a deleted line. It is left out of the count when:
 * - its change block is hidden by the switches (lib/semantic-noise.ts `hidden`), and the reader has not opened it;
 * - it is a line a moved symbol carried over unchanged, and Moved code is on (lib/moved-symbols-view.ts);
 * - its file is set aside as a lockfile or generated file, and Lockfiles and generated files is on.
 * A file not compared yet counts every changed line: a count is never lower than what the reader sees.
 */

/** One file, as the count reads it. */
export interface ReadingFile {
  /** The file's key in its view. */
  key: string;
  path: string;
  /** Added and deleted lines, from the file list. */
  additions: number;
  deletions: number;
  /** Its change blocks, once compared; undefined until then. */
  blocks?: readonly NoiseBlock[];
  /** Blocks the reader opened, by `blockKey`. */
  shown?: ReadonlySet<string>;
  /** Lines a moved symbol carried over unchanged, as `a12` and `b7` (lib/moved-symbols-view.ts `movedLineKeys`). */
  moved?: ReadonlySet<string>;
  /** Why the file is set aside, when Lockfiles and generated files would set it aside. */
  setAside?: string;
  /** Why a file that would be set aside stays open (lib/noise-safety.ts): a lockfile risk, a sensitive path. */
  keptOpen?: readonly string[];
  /**
   * A lockfile's dependency summary line (lib/dependency-summary.ts): its folded blocks are one entry of the Hidden
   * list, under the summary, not one per block.
   */
  dependencyLine?: string;
}

/** One hidden piece: a block, a moved symbol's kept lines, or a whole file set aside. */
export interface LedgerEntry {
  key: string;
  path: string;
  /** The switch it counts under. */
  category: NoiseSwitch;
  /** Its words: "Line breaks and trailing commas", "Moved code", "Set aside: Known lockfile". */
  label: string;
  /** Changed lines it hides. */
  lines: number;
  /** Where it is, to show it: a block's first line on its side. */
  side?: 'before' | 'after';
  line?: number;
  /** A block's key in its diff (`blockKey`). */
  block?: string;
  /** Every block's key, for an entry that holds several (a lockfile under its summary). */
  blocks?: string[];
}

export interface ReadingLoad {
  /** Every changed line. */
  changed: number;
  /** Changed lines the reviewer reads. */
  toRead: number;
  /** Changed lines hidden, by the switch each counts under. */
  hidden: Record<NoiseSwitch, number>;
  /** Every hidden piece, file by file, in the files' order. */
  entries: LedgerEntry[];
  /** Files compared so far, of all. */
  compared: number;
  files: number;
  /** Files kept open by a safety rule, with why. */
  kept: { key: string; path: string; reasons: readonly string[] }[];
}

const noHidden = (): Record<NoiseSwitch, number> => ({
  whitespace: 0,
  'line-breaks': 0,
  quotes: 0,
  commas: 0,
  semicolons: 0,
  comments: 0,
  imports: 0,
  reorder: 0,
  'import-order': 0,
  renames: 0,
  dependencies: 0,
  moves: 0,
  generated: 0,
});

const lineKeys = (block: NoiseBlock) => [
  ...Array.from({ length: block.oldCount }, (_, i) => `b${block.oldStart + i}`),
  ...Array.from({ length: block.newCount }, (_, i) => `a${block.newStart + i}`),
];

/** The lines to read in `files` under `switches`, with the ledger of what is hidden. */
export function readingLoad(files: readonly ReadingFile[], switches: NoiseSwitches): ReadingLoad {
  const result: ReadingLoad = { changed: 0, toRead: 0, hidden: noHidden(), entries: [], compared: 0, files: files.length, kept: [] };
  for (const file of files) {
    const changed = file.additions + file.deletions;
    result.changed += changed;
    if (file.blocks) result.compared++;
    if (file.keptOpen?.length) result.kept.push({ key: file.key, path: file.path, reasons: file.keptOpen });
    if (switches.generated && file.setAside && !file.keptOpen?.length) {
      result.hidden.generated += changed;
      result.entries.push({ key: file.key, path: file.path, category: 'generated', label: `Set aside: ${file.setAside}`, lines: changed });
      continue;
    }
    const gone = new Set<string>();
    let lockEntry: LedgerEntry | undefined;
    for (const block of file.blocks ?? []) {
      if (!hidden(block, switches) || file.shown?.has(blockKey(block))) continue;
      const keys = lineKeys(block);
      const names = blockSwitches(block);
      const category: BlockSwitch = leadSwitch(names) ?? 'comments';
      result.hidden[category] += keys.length;
      for (const key of keys) gone.add(key);
      if (category === 'dependencies' && file.dependencyLine !== undefined) {
        // One entry for the lockfile, under its summary.
        if (lockEntry) {
          lockEntry.lines += keys.length;
          lockEntry.blocks = [...(lockEntry.blocks ?? []), blockKey(block)];
          continue;
        }
        lockEntry = {
          key: file.key,
          path: file.path,
          category,
          label: `Under its summary: ${file.dependencyLine}`,
          lines: keys.length,
          side: block.newCount ? 'after' : 'before',
          line: block.newCount ? block.newStart : block.oldStart,
          blocks: [blockKey(block)],
        };
        result.entries.push(lockEntry);
        continue;
      }
      result.entries.push({
        key: file.key,
        path: file.path,
        category,
        label: runLabel([block]) ?? switchesLabel(names),
        lines: keys.length,
        side: block.newCount ? 'after' : 'before',
        line: block.newCount ? block.newStart : block.oldStart,
        block: blockKey(block),
      });
    }
    if (switches.moves && file.moved?.size) {
      let lines = 0;
      for (const key of file.moved)
        if (!gone.has(key)) {
          gone.add(key);
          lines++;
        }
      if (lines) {
        result.hidden.moves += lines;
        const first = [...file.moved].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0];
        result.entries.push({
          key: file.key,
          path: file.path,
          category: 'moves',
          label: 'Moved code, dimmed',
          lines,
          side: first.startsWith('a') ? 'after' : 'before',
          line: Number(first.slice(1)),
        });
      }
    }
    // Never below zero: GitHub's counts and the blocks come from the same patch, but a view may hold another diff.
    result.toRead += Math.max(0, changed - gone.size);
  }
  return result;
}

/** "You read 412 of 1,280 changed lines." */
export function readingSentence(load: Pick<ReadingLoad, 'changed' | 'toRead'>): string {
  return `You read ${load.toRead.toLocaleString('en-US')} of ${load.changed.toLocaleString('en-US')} changed ${load.changed === 1 ? 'line' : 'lines'}.`;
}

/** A file of a view's list, before its comparison and openings are read. */
export interface ReadingListFile extends Omit<ReadingFile, 'blocks' | 'moved' | 'shown'> {
  /** Its revision key (`changeFileKey`): comparisons, moves and openings are kept under it. */
  fileKey: string;
  /** Blocks the view already has, in place of the store's comparison: a lockfile's, from its patch. */
  fixedBlocks?: readonly NoiseBlock[];
}

/** Where a file's comparison, moves and openings are read from: the app's stores, or a test's. */
export interface ReadingStores {
  blocks: (fileKey: string) => ReadingFile['blocks'];
  marks: (fileKey: string) => Parameters<typeof movedLineKeys>[0] | undefined;
  opened: (fileKey: string) => KeptDiff | undefined;
}

/**
 * Each file as the count reads it: its blocks, the blocks and moved code the reader opened (Show takes them off the
 * list, lib/diff-file-memory.ts), and the lines moves dim.
 */
export function readingInputs(files: readonly ReadingListFile[], stores: ReadingStores): ReadingFile[] {
  return files.map(({ fileKey, fixedBlocks, ...file }) => {
    const marks = stores.marks(fileKey);
    const opened = stores.opened(fileKey);
    return { ...file, blocks: fixedBlocks ?? stores.blocks(fileKey), shown: opened?.noise, moved: marks?.length && !opened?.moves ? movedLineKeys(marks) : undefined };
  });
}
