import type * as TreeSitter from 'web-tree-sitter';
import { diffArrays } from 'diff';
import { COMMENTS, STRINGS, starts } from './semantic-noise';

/**
 * Token marks inside changed lines: which syntax tokens of a change block changed, read from the two trees the quiet
 * changes comparison already parses (lib/semantic-noise.ts `classifyBlocks`), so they cost no parse of their own.
 *
 * A change block's removed lines and added lines are each read as atoms: the tree's leaf tokens, with strings,
 * comments and leaves that hold spaces split into words. The two atom lists are diffed with Myers (`diffArrays`) across
 * the whole block, not line by line, so a call reflowed over several lines lines up with the one-line call it was,
 * and only a new argument shows. Then:
 * - changed atoms on a line join across the spaces between them;
 * - a short unchanged run (4 characters at most) between two changed runs, one of them 6 characters or more, joins
 *   them, so a reworded phrase reads as one mark, not as confetti;
 * - a block where most of both sides changed (more than 70% of their characters) is a rewrite: it gets no marks, and
 *   the line colour alone says it changed.
 *
 * Marks are display only: they never hide a line or a character. A block that cannot be read this way gets no marks
 * at all, and the diff keeps the inline mode the reader chose (Pierre's word marks): a side with a parse error or a
 * missing node in the block's lines, a line longer than Pierre's own limit for inline marks, more atoms than
 * TOKEN_DIFF_MAX_ATOMS or more edits than TOKEN_DIFF_MAX_EDITS, a file past TOKEN_DIFF_FILE_ATOMS, or a block that only adds or only removes lines, where Pierre marks nothing either.
 */

/** Pierre's own `maxLineDiffLength`: a longer line gets no inline marks there either. */
export const TOKEN_DIFF_MAX_LINE = 1000;
/** Atoms on one side of a block, at most: a larger block keeps the word marks. */
export const TOKEN_DIFF_MAX_ATOMS = 4000;
/**
 * Atoms added and removed in a block, at most. Myers' cost grows with the edits times the atoms: a block of 4,000
 * atoms a side that changed throughout took about a second in the worker; with this cap a block gives up in about
 * 15 ms and keeps the word marks.
 */
export const TOKEN_DIFF_MAX_EDITS = 600;
/**
 * Atoms read in one file's comparison, at most: past it, the file's later blocks keep the word marks, so a file of
 * many large blocks costs the worker a bounded time on top of its parse.
 */
export const TOKEN_DIFF_FILE_ATOMS = 60_000;
/** A block whose changed characters are more than this share of both sides is a rewrite: no marks. */
export const REWRITE_SHARE = 0.7;
/** An unchanged run this short between two changed runs joins them when one of them is at least JOIN_NEAR long. */
const JOIN_GAP = 4;
const JOIN_NEAR = 6;

/**
 * One line's marks: its length in UTF-16 code units, then the `[start, end)` column pairs of its changed tokens. A
 * line with only its length has no marks: its change is all layout, or its block is a rewrite.
 */
export type LineMark = readonly number[];
/** A change block's marks, line by line: `before[k]` is the block's k-th removed line, `after[k]` its k-th added one. */
export interface BlockMarks {
  before: LineMark[];
  after: LineMark[];
}

interface Atom {
  /** What two atoms compare by: the kind of token and its text. */
  key: string;
  /** Its row in the side's text, and its columns in that row. */
  row: number;
  start: number;
  end: number;
  /** Spaces inside a string count as atoms, but not toward the rewrite share. */
  blank: boolean;
}

const STRING_NODES: ReadonlySet<string> = new Set([...STRINGS, 'concatenated_string', 'double_quote_scalar', 'single_quote_scalar', 'block_scalar']);
/** Words, runs of spaces, and single other characters. The `u` flag keeps a surrogate pair whole. */
const WORDS = /[\p{L}\p{N}\p{M}_$]+|[^\S\n]+|\n|[^\s\p{L}\p{N}\p{M}_$]/gu;

/**
 * The atoms of rows `row`…`row + count - 1` of a side, or undefined when they cannot be read: an error or a missing
 * node reaches them, or there are too many.
 */
export function blockAtoms(
  tree: TreeSitter.Tree,
  text: string,
  lineStarts: readonly number[],
  row: number,
  count: number,
  limit = TOKEN_DIFF_MAX_ATOMS
): Atom[] | undefined {
  const from = lineStarts[row] ?? text.length;
  const to = lineStarts[row + count] ?? text.length;
  const atoms: Atom[] = [];
  let failed = false;
  let rowHint = row;
  const rowOf = (index: number) => {
    while (rowHint + 1 < lineStarts.length && lineStarts[rowHint + 1] <= index) rowHint++;
    while (rowHint > 0 && lineStarts[rowHint] > index) rowHint--;
    return rowHint;
  };
  const push = (key: string, start: number, end: number, blank = false) => {
    if (atoms.length >= limit) {
      failed = true;
      return;
    }
    const r = rowOf(start);
    atoms.push({ key, row: r, start: start - lineStarts[r], end: end - lineStarts[r], blank });
  };
  /** Splits text into word atoms; spaces count only in strings. */
  const words = (kind: string, start: number, end: number, spaces: boolean) => {
    const value = text.slice(start, end);
    for (const match of value.matchAll(WORDS)) {
      const word = match[0];
      const at = start + (match.index ?? 0);
      if (word === '\n') continue;
      const blank = !/\S/.test(word);
      if (blank && !spaces) continue;
      push(`${kind}${blank ? ' ' : word}`, at, at + word.length, blank);
    }
  };
  let covered = from;
  const emit = (type: string, start: number, end: number) => {
    const a = Math.max(start, from),
      b = Math.min(end, to);
    if (b <= a) return;
    // Text no leaf covers (rare: a grammar that skips a token) still counts, word by word.
    if (a > covered) words('t', covered, a, false);
    covered = Math.max(covered, b);
    const value = text.slice(a, b);
    if (COMMENTS.has(type)) words('m', a, b, false);
    else if (STRING_NODES.has(type)) words('s', a, b, true);
    else if (/\s/.test(value)) words('t', a, b, false);
    else push(`c${value}`, a, b);
  };
  const cursor = tree.walk();
  try {
    const visit = (): void => {
      if (failed) return;
      const type = cursor.nodeType;
      if (type === 'ERROR' || cursor.nodeIsMissing) {
        failed = true;
        return;
      }
      const start = cursor.startIndex,
        end = cursor.endIndex;
      if (COMMENTS.has(type) || STRING_NODES.has(type)) {
        emit(type, start, end);
        return;
      }
      // The first child that reaches the block: a long file's siblings before it are not walked one by one.
      if (!(start < from ? cursor.gotoFirstChildForIndex(from) : cursor.gotoFirstChild())) {
        emit(type, start, end);
        return;
      }
      do {
        if (failed) break;
        const childStart = cursor.startIndex,
          childEnd = cursor.endIndex;
        if (childStart >= to) break;
        if (childEnd < from || (childEnd === from && childStart < from)) continue;
        visit();
      } while (cursor.gotoNextSibling());
      cursor.gotoParent();
    };
    visit();
  } finally {
    cursor.delete();
  }
  if (failed) return undefined;
  if (covered < to) words('t', covered, to, false);
  return atoms.length > limit ? undefined : atoms;
}

/** Spans on each row of a side, from its atoms and which of them changed, with the readability joins. */
function rowSpans(atoms: readonly Atom[], changed: readonly boolean[], lineText: (row: number) => string): Map<number, [number, number][]> {
  const spans = new Map<number, [number, number][]>();
  for (let i = 0; i < atoms.length; i++) {
    if (!changed[i]) continue;
    const atom = atoms[i];
    const list = spans.get(atom.row) ?? [];
    spans.set(atom.row, list);
    const last = list.at(-1);
    // Changed atoms join across the spaces between them.
    if (last && !/\S/.test(lineText(atom.row).slice(last[1], atom.start))) last[1] = atom.end;
    else list.push([atom.start, atom.end]);
  }
  for (const [row, list] of spans) {
    const joined: [number, number][] = [];
    for (const span of list) {
      const last = joined.at(-1);
      if (last && span[0] - last[1] <= JOIN_GAP && Math.max(last[1] - last[0], span[1] - span[0]) >= JOIN_NEAR) last[1] = span[1];
      else joined.push([span[0], span[1]]);
    }
    // A blank span (spaces changed inside a string) stays: it is the change.
    spans.set(row, joined);
  }
  return spans;
}

/**
 * Marks for one change block, from both sides' trees and texts and where the block sits in each (comparisonTexts'
 * rows). Undefined when the block keeps Pierre's word marks.
 */
export function blockMarks(
  sides: {
    before: { tree: TreeSitter.Tree | null; text: string; starts: readonly number[]; row: number; count: number };
    after: { tree: TreeSitter.Tree | null; text: string; starts: readonly number[]; row: number; count: number };
  },
  /** Atoms the file's comparison may still read (TOKEN_DIFF_FILE_ATOMS); what this block reads comes off it. */
  budget = { atoms: Infinity }
): BlockMarks | undefined {
  const { before, after } = sides;
  if (!before.count || !after.count || !before.tree || !after.tree) return undefined;
  const lineOf = (side: typeof before) => {
    const lines: string[] = [];
    for (let r = side.row; r < side.row + side.count; r++) {
      const start = side.starts[r] ?? side.text.length;
      const next = side.starts[r + 1];
      const line = side.text.slice(start, next === undefined ? side.text.length : next - 1);
      if (line.length > TOKEN_DIFF_MAX_LINE) return undefined;
      lines.push(line);
    }
    return lines;
  };
  const oldLines = lineOf(before),
    newLines = lineOf(after);
  if (!oldLines || !newLines) return undefined;
  const oldAtoms = blockAtoms(before.tree, before.text, before.starts, before.row, before.count, Math.min(TOKEN_DIFF_MAX_ATOMS, budget.atoms));
  if (oldAtoms) budget.atoms -= oldAtoms.length;
  const newAtoms = oldAtoms && blockAtoms(after.tree, after.text, after.starts, after.row, after.count, Math.min(TOKEN_DIFF_MAX_ATOMS, budget.atoms));
  if (newAtoms) budget.atoms -= newAtoms.length;
  if (!oldAtoms || !newAtoms) return undefined;
  const oldChanged = oldAtoms.map(() => false),
    newChanged = newAtoms.map(() => false);
  let i = 0,
    j = 0;
  const parts = diffArrays(
    oldAtoms.map((atom) => atom.key),
    newAtoms.map((atom) => atom.key),
    { maxEditLength: TOKEN_DIFF_MAX_EDITS }
  );
  if (!parts) return undefined;
  for (const part of parts) {
    const n = part.count ?? part.value.length;
    if (part.removed) for (let k = 0; k < n; k++) oldChanged[i++] = true;
    else if (part.added) for (let k = 0; k < n; k++) newChanged[j++] = true;
    else {
      i += n;
      j += n;
    }
  }
  const share = (atoms: readonly Atom[], changed: readonly boolean[]) => {
    let all = 0,
      moved = 0;
    atoms.forEach((atom, k) => {
      if (atom.blank) return;
      all += atom.end - atom.start;
      if (changed[k]) moved += atom.end - atom.start;
    });
    return all ? moved / all : 0;
  };
  const rewrite = share(oldAtoms, oldChanged) > REWRITE_SHARE && share(newAtoms, newChanged) > REWRITE_SHARE;
  const marksOf = (side: typeof before, lines: readonly string[], atoms: readonly Atom[], changed: readonly boolean[]): LineMark[] => {
    const spans = rewrite ? new Map<number, [number, number][]>() : rowSpans(atoms, changed, (row) => lines[row - side.row] ?? '');
    return lines.map((line, k) => [line.length, ...(spans.get(side.row + k) ?? []).flat()]);
  };
  return { before: marksOf(before, oldLines, oldAtoms, oldChanged), after: marksOf(after, newLines, newAtoms, newChanged) };
}

/**
 * Marks for every block of a comparison (comparisonTexts' blocks), from its two trees; undefined for a block that
 * keeps the word marks. A failure on one block leaves the others theirs.
 */
export function comparisonMarks(
  texts: { before: string; after: string; blocks: readonly { oldRow: number; oldCount: number; newRow: number; newCount: number }[] },
  beforeTree: TreeSitter.Tree | null,
  afterTree: TreeSitter.Tree | null
): (BlockMarks | undefined)[] {
  const oldStarts = starts(texts.before),
    newStarts = starts(texts.after);
  const budget = { atoms: TOKEN_DIFF_FILE_ATOMS };
  return texts.blocks.map((block) => {
    if (budget.atoms <= 0) return undefined;
    try {
      return blockMarks(
        {
          before: { tree: beforeTree, text: texts.before, starts: oldStarts, row: block.oldRow, count: block.oldCount },
          after: { tree: afterTree, text: texts.after, starts: newStarts, row: block.newRow, count: block.newCount },
        },
        budget
      );
    } catch {
      return undefined;
    }
  });
}

/** A diff's marks by side and line (`a12` for new line 12, `b7` for old line 7), for the renderer to paint. */
export interface TokenMarks {
  /** Changes whenever the marks do: the diff's options carry it, so Pierre draws again when marks land. */
  key: string;
  lines: ReadonlyMap<string, LineMark>;
}
const keys = new WeakMap<object, string>();
let nextKey = 0;
/** The marks of a file's compared blocks, keyed by line; undefined when no block has any. */
export function lineMarks(
  blocks: readonly { oldStart: number; newStart: number; marks?: BlockMarks }[] | undefined
): TokenMarks | undefined {
  if (!blocks?.some((block) => block.marks)) return undefined;
  const lines = new Map<string, LineMark>();
  for (const block of blocks) {
    if (!block.marks) continue;
    block.marks.before.forEach((mark, k) => lines.set(`b${block.oldStart + k}`, mark));
    block.marks.after.forEach((mark, k) => lines.set(`a${block.newStart + k}`, mark));
  }
  let key = keys.get(blocks);
  if (!key) keys.set(blocks, (key = `t${++nextKey}`));
  return { key, lines };
}
