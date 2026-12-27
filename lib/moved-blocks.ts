import { diffArrays } from 'diff';
import { SKETCH, sketchSimilarity, type MoveEnd, type MoveFile, type SymbolMove } from './moved-symbols';
import { hasHiddenCharacters, sensitivePath } from './noise-safety';
import type { LineMark } from './token-diff';

/**
 * Moved blocks: runs of changed lines that left one place and arrived at another, matched after the moved-symbol pass
 * (lib/moved-symbols.ts) over the changed lines it left, within a file and across the files of a language family.
 * They cover what symbols do not: statements moved inside or between functions, test cases, config entries, a
 * function body extracted into a new function or inlined into its caller.
 *
 * Each changed file sends its change blocks' lines (`FileChanges`), read in the tree-sitter worker with its symbols.
 * A line compares by its text with the indentation at both ends left out (`key`); blank lines are skipped. A line with
 * a bidirectional control or a zero-width character never compares, and a security-sensitive file
 * (lib/noise-safety.ts) is left out whole: its lines are never dimmed.
 *
 * Matching (`matchBlocks`) runs two passes:
 * 1. Exact runs. Every window of three consecutive non-blank lines of one change block is keyed by their texts. A
 *    window that both sides hold exactly once is a seed; a window seen more than `FILLER_WINDOWS` times in all is
 *    filler (`},` repeated) and seeds nothing, and a window of fewer than two substantive lines (a word, four
 *    characters) seeds nothing either. A seed grows both ways while the lines stay equal and keep their indentation
 *    relative to each other, so a line dedented out of a block stops it. Runs are kept longest first; a kept run needs
 *    `MIN_BLOCK_LINES` lines, `MIN_BLOCK_SUBSTANTIVE` substantive ones and `MIN_BLOCK_CHARS` characters that are not
 *    spaces, and must leave its own change block (`at`): a block re-indented in place is not a move. Two runs between
 *    the same change blocks with at most `JOIN_GAP` lines between them on both sides join into one block, the lines
 *    between being its edits.
 * 2. Moved and edited. A change block side that only removes or only adds lines (a few lines on the other side
 *    allowed, the call an extract leaves), and each of its paragraphs, is a unit. Units are compared by the Jaccard
 *    similarity of their token 4-grams (bottom-k sketches, as symbols are). A pair matches at `BLOCK_SIMILAR` only when
 *    it beats every rival pair of either unit by `BLOCK_MARGIN`, their sizes are within `BLOCK_SIZE_RATIO`, and the line
 *    diff of the two keeps at least `MIN_KEPT_SHARE` of the lines of each: the same lines in another order (an anagram)
 *    keep few, and never match. Sibling near-duplicates rival each other within the margin, and match nothing.
 *
 * A match only dims the lines its line diff keeps (lib/moved-symbols-view.ts); its edits keep their colour, with token
 * marks on the edited lines paired by the line diff. A block move is never folded.
 *
 * A block inside a new function whose lines came from a function that stays, where the old place gained a call to the
 * new one, is an extract ("Extracted from `flush()`"). A block inside a function that stays whose lines came from a
 * function that went, where the new place lost a call to it, is an inline.
 *
 * Work is bounded: a file sends at most `MAX_FILE_BLOCK_LINES` changed lines (more, and its family's block pass is
 * skipped), a PR side at most `MAX_BLOCK_LINES`, and the similarity pass makes at most `MAX_BLOCK_PAIRS` comparisons,
 * past which it is dropped whole: a cut-off never leaves a match whose rival went unseen.
 */

export const MIN_BLOCK_LINES = 3;
export const MIN_BLOCK_SUBSTANTIVE = 2;
export const MIN_BLOCK_CHARS = 30;
/** A window seen more often than this, on both sides together, is filler. */
export const FILLER_WINDOWS = 32;
/** Lines between two exact runs that still join them. */
export const JOIN_GAP = 2;
export const BLOCK_SIMILAR = 0.85;
export const BLOCK_MARGIN = 0.1;
export const BLOCK_SIZE_RATIO = 1.5;
/** A moved-and-edited unit's least non-blank lines, substantive lines and tokens. */
export const MIN_SIMILAR_LINES = 4;
const MIN_SIMILAR_SUBSTANTIVE = 3;
export const MIN_SIMILAR_TOKENS = 40;
/** Share of each side's lines the line diff of a moved-and-edited pair must keep. */
export const MIN_KEPT_SHARE = 0.5;
export const MAX_FILE_BLOCK_LINES = 20_000;
export const MAX_BLOCK_LINES = 100_000;
export const MAX_BLOCK_PAIRS = 20_000;
/** Lines longer than this never compare. */
const MAX_LINE = 2000;
/** Lines a unit holds at most: a larger one is read by its paragraphs only. */
const MAX_UNIT_LINES = 400;
/** Lines on the other side of a change block that still leave it a unit: the call an extract leaves. */
const UNIT_OTHER_LINES = 3;
const FLOOR = 0.4;
const RIVAL_RATIO = 2;
/** Token marks: Pierre's own line limit, and the rewrite share (lib/token-diff.ts). */
const MARK_MAX_LINE = 1000;
const REWRITE_SHARE = 0.7;

/** One change block of a file: its removed lines and its added lines, each with the line it starts at (from 1). */
export interface ChangeRun {
  oldStart: number;
  oldLines: string[];
  newStart: number;
  newLines: string[];
  /** A modified file's removed lines: the new lines they sit between, joined over blank and punctuation lines. */
  at?: [number, number];
}
/** A callable definition that reaches a changed line, for extract and inline. */
export interface BlockScope {
  name: string;
  label: string;
  start: number;
  end: number;
  signatureEnd: number;
}
/** A changed file's change blocks, as the block pass reads them (`FilePrints.changes`). */
export interface FileChanges {
  runs: ChangeRun[];
  scopes: { before: BlockScope[]; after: BlockScope[] };
  /** More changed lines than `MAX_FILE_BLOCK_LINES`: the lines were not sent, and the family's block pass is skipped. */
  capped?: boolean;
}

/** One end of a block move: where its lines are on its side. */
export type BlockEnd = Omit<MoveEnd, 'kind'> & { kind: 'block' };
export type BlockKind = 'move' | 'extract' | 'inline';
export interface BlockMove {
  from: BlockEnd;
  to: BlockEnd;
  /** Every non-blank line is the same, indentation aside. */
  exact: boolean;
  renamed: false;
  similarity: number;
  commentsChanged: false;
  block: BlockKind;
  /** An extract's or inline's functions: where the lines were (`from`) and where they are (`to`). */
  scopes?: { from: string; to: string };
  /** Per-line hashes from `start` to `end` of each end (0 for a blank line), for the line diff (`moveEdits`). */
  lines: { before: Uint32Array; after: Uint32Array };
  /** Token marks on edited lines the line diff pairs, by line, on each side. */
  marks?: { before: [number, LineMark][]; after: [number, LineMark][] };
}
export interface BlocksResult {
  blocks: BlockMove[];
  /** A limit was reached: the pass, or its similarity half, was dropped. */
  capped: boolean;
  compared: number;
  ms: number;
}

// ── Building a file's changes (in the worker) ───────────────────────────────

/**
 * A file's changes from the comparison's two texts and blocks (0-based rows), or from an added or deleted file's text.
 * `at` gives a removed row's place among the new lines (lib/syntax-scope.ts `symbolSidesOf`).
 */
export function fileChanges(
  input:
    | { mode: 'modified'; before: string; after: string; blocks: readonly { oldRow: number; oldCount: number; newRow: number; newCount: number }[]; at?: (row: number) => [number, number] | undefined }
    | { mode: 'added' | 'deleted'; text: string },
  scopes: FileChanges['scopes'] = { before: [], after: [] }
): FileChanges {
  const split = (text: string) => {
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
  };
  if (input.mode !== 'modified') {
    const lines = split(input.text);
    if (lines.length > MAX_FILE_BLOCK_LINES) return { runs: [], scopes, capped: true };
    const run: ChangeRun = input.mode === 'added' ? { oldStart: 1, oldLines: [], newStart: 1, newLines: lines } : { oldStart: 1, oldLines: lines, newStart: 1, newLines: [] };
    return { runs: lines.length ? [run] : [], scopes };
  }
  const before = split(input.before),
    after = split(input.after);
  let total = 0;
  for (const block of input.blocks) total += Math.max(block.oldCount, block.newCount);
  if (total > MAX_FILE_BLOCK_LINES) return { runs: [], scopes, capped: true };
  const runs = input.blocks.map((block): ChangeRun => {
    const first = block.oldCount ? input.at?.(block.oldRow) : undefined,
      last = block.oldCount ? input.at?.(block.oldRow + block.oldCount - 1) : undefined;
    return {
      oldStart: block.oldRow + 1,
      oldLines: before.slice(block.oldRow, block.oldRow + block.oldCount),
      newStart: block.newRow + 1,
      newLines: after.slice(block.newRow, block.newRow + block.newCount),
      ...(first && last ? { at: [Math.min(first[0], last[0]), Math.max(first[1], last[1])] as [number, number] } : {}),
    };
  });
  return { runs, scopes };
}

// ── Hashing ─────────────────────────────────────────────────────────────────

const fnv = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
};
const mix = (h: number) => {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
};
const WORD = /[\p{L}\p{N}_$]/u;
const TOKENS = /[\p{L}\p{N}_$]+|\S/gu;

// ── Matching ────────────────────────────────────────────────────────────────

/** A non-blank changed line, as the passes read it. */
interface Line {
  file: number;
  run: number;
  /** Its change block side, across the PR: lines of one segment are consecutive in the side's list. */
  seg: number;
  line: number;
  /** Its text without indentation, hashed; 0 for a line that never compares. */
  key: number;
  indent: number;
  substantive: boolean;
  chars: number;
  text: string;
}
interface Side {
  lines: Line[];
  consumed: Uint8Array;
  /** Each segment's first and last index in `lines`. */
  segs: { file: number; run: number; first: number; last: number }[];
}

function readSide(files: readonly MoveFile[], side: 'before' | 'after'): Side {
  const lines: Line[] = [];
  const segs: Side['segs'] = [];
  files.forEach((file, f) => {
    const changes = file.prints.changes;
    if (!changes || sensitivePath(side === 'before' ? (file.previousPath ?? file.path) : file.path)) return;
    changes.runs.forEach((run, r) => {
      const texts = side === 'before' ? run.oldLines : run.newLines;
      const start = side === 'before' ? run.oldStart : run.newStart;
      const seg = segs.length;
      const first = lines.length;
      texts.forEach((text, k) => {
        const trimmed = text.trim();
        if (!trimmed) return;
        const ok = trimmed.length <= MAX_LINE && !hasHiddenCharacters(text);
        lines.push({
          file: f,
          run: r,
          seg,
          line: start + k,
          key: ok ? fnv(trimmed) | 1 : 0,
          indent: text.length - text.trimStart().length,
          substantive: WORD.test(trimmed) && trimmed.length >= 4,
          chars: trimmed.replace(/\s+/g, '').length,
          text,
        });
      });
      if (lines.length > first) segs.push({ file: f, run: r, first, last: lines.length - 1 });
      else segs.push({ file: f, run: r, first, last: first - 1 });
    });
  });
  return { lines, consumed: new Uint8Array(lines.length), segs };
}

/** Marks the lines of `side` in `file` from `start` to `end` as taken. */
function consume(side: Side, fileIndex: number, start: number, end: number) {
  for (const seg of side.segs) {
    if (seg.file !== fileIndex) continue;
    for (let i = seg.first; i <= seg.last; i++) if (side.lines[i].line >= start && side.lines[i].line <= end) side.consumed[i] = 1;
  }
}

/** Whether a removed range and an added range of the same file are one edit in place. */
function inPlace(files: readonly MoveFile[], from: Line, to: Line, toLast: Line): boolean {
  if (from.file !== to.file) return false;
  if (from.run === to.run) return true;
  const at = files[from.file].prints.changes?.runs[from.run]?.at;
  if (!at) return false;
  return to.line <= at[1] + 1 && toLast.line >= at[0] - 1;
}

/** A pair of ranges, by index in each side's list. */
interface Range {
  b: number;
  a: number;
  /** Lines on each side: equal for an exact run. */
  bLen: number;
  aLen: number;
  exact: boolean;
  similarity: number;
}

const substantiveCount = (side: Side, first: number, count: number) => {
  let n = 0;
  for (let i = first; i < first + count; i++) if (side.lines[i].substantive) n++;
  return n;
};
const charCount = (side: Side, first: number, count: number) => {
  let n = 0;
  for (let i = first; i < first + count; i++) n += side.lines[i].chars;
  return n;
};
const anyConsumed = (side: Side, first: number, count: number) => {
  for (let i = first; i < first + count; i++) if (side.consumed[i]) return true;
  return false;
};
const take = (side: Side, first: number, count: number) => {
  for (let i = first; i < first + count; i++) side.consumed[i] = 1;
};

/** The exact runs: unique seeds of three lines, grown both ways, longest kept first, then joined. */
function exactRuns(files: readonly MoveFile[], before: Side, after: Side): Range[] {
  const B = before.lines,
    A = after.lines;
  const windows = (side: Side) => {
    const map = new Map<number, number[]>();
    const L = side.lines;
    for (let i = 0; i + 2 < L.length; i++) {
      if (L[i].seg !== L[i + 2].seg || !L[i].key || !L[i + 1].key || !L[i + 2].key) continue;
      if (side.consumed[i] || side.consumed[i + 1] || side.consumed[i + 2]) continue;
      if (+L[i].substantive + +L[i + 1].substantive + +L[i + 2].substantive < 2) continue;
      const key = mix(Math.imul(mix(Math.imul(L[i].key, 0x9e3779b1) ^ L[i + 1].key), 0x85ebca6b) ^ L[i + 2].key);
      const list = map.get(key);
      if (!list) map.set(key, [i]);
      else if (list.length <= FILLER_WINDOWS) list.push(i);
    }
    return map;
  };
  const bw = windows(before),
    aw = windows(after);
  const runs = new Map<string, Range>();
  const same = (i: number, j: number, delta: number) =>
    !!B[i].key && B[i].key === A[j].key && B[i].indent - A[j].indent === delta && !before.consumed[i] && !after.consumed[j];
  for (const [key, bs] of bw) {
    const as = aw.get(key);
    if (!as || bs.length !== 1 || as.length !== 1 || bs.length + as.length > FILLER_WINDOWS) continue;
    const i = bs[0],
      j = as[0];
    const delta = B[i].indent - A[j].indent;
    if (!same(i, j, delta) || !same(i + 1, j + 1, delta) || !same(i + 2, j + 2, delta)) continue;
    let s = 0;
    while (i - s - 1 >= 0 && j - s - 1 >= 0 && B[i - s - 1].seg === B[i].seg && A[j - s - 1].seg === A[j].seg && same(i - s - 1, j - s - 1, delta)) s++;
    let e = 3;
    while (i + e < B.length && j + e < A.length && B[i + e].seg === B[i].seg && A[j + e].seg === A[j].seg && same(i + e, j + e, delta)) e++;
    const id = `${i - s},${j - s}`;
    if (!runs.has(id)) runs.set(id, { b: i - s, a: j - s, bLen: s + e, aLen: s + e, exact: true, similarity: 1 });
  }
  const kept: Range[] = [];
  for (const run of [...runs.values()].sort((x, y) => y.bLen - x.bLen || charCount(before, y.b, y.bLen) - charCount(before, x.b, x.bLen))) {
    if (run.bLen < MIN_BLOCK_LINES) continue;
    if (anyConsumed(before, run.b, run.bLen) || anyConsumed(after, run.a, run.aLen)) continue;
    if (substantiveCount(before, run.b, run.bLen) < MIN_BLOCK_SUBSTANTIVE || charCount(before, run.b, run.bLen) < MIN_BLOCK_CHARS) continue;
    if (inPlace(files, B[run.b], A[run.a], A[run.a + run.aLen - 1])) continue;
    take(before, run.b, run.bLen);
    take(after, run.a, run.aLen);
    kept.push(run);
  }
  // Runs between the same two change blocks with a few lines between them on both sides are one moved block.
  kept.sort((x, y) => B[x.b].seg - B[y.b].seg || A[x.a].seg - A[y.a].seg || x.b - y.b);
  const joined: Range[] = [];
  for (const run of kept) {
    const last = joined.at(-1);
    if (last && B[last.b].seg === B[run.b].seg && A[last.a].seg === A[run.a].seg) {
      const gapB = run.b - (last.b + last.bLen),
        gapA = run.a - (last.a + last.aLen);
      const free = (side: Side, first: number, count: number) => !anyConsumed(side, first, count);
      if (gapB >= 0 && gapA >= 0 && gapB <= JOIN_GAP && gapA <= JOIN_GAP && free(before, last.b + last.bLen, gapB) && free(after, last.a + last.aLen, gapA)) {
        take(before, last.b + last.bLen, gapB);
        take(after, last.a + last.aLen, gapA);
        last.bLen = run.b + run.bLen - last.b;
        last.aLen = run.a + run.aLen - last.a;
        if (gapB || gapA) last.exact = false;
        continue;
      }
    }
    joined.push({ ...run });
  }
  return joined;
}

/** A unit of the similarity pass: a change block side, or one of its paragraphs. */
interface Unit {
  side: Side;
  first: number;
  count: number;
  tokens: number;
  sketch: Uint32Array;
}

function units(side: Side, files: readonly MoveFile[], which: 'before' | 'after'): Unit[] {
  const result: Unit[] = [];
  const unit = (first: number, count: number) => {
    if (count < MIN_SIMILAR_LINES || count > MAX_UNIT_LINES || anyConsumed(side, first, count)) return;
    if (substantiveCount(side, first, count) < MIN_SIMILAR_SUBSTANTIVE) return;
    const stream: number[] = [];
    for (let i = first; i < first + count; i++) {
      if (!side.lines[i].key) return;
      for (const token of side.lines[i].text.match(TOKENS) ?? []) stream.push(fnv(token));
    }
    if (stream.length < MIN_SIMILAR_TOKENS) return;
    const shingles = new Set<number>();
    for (let i = 0; i + 3 < stream.length; i++) {
      let h = stream[i];
      h = Math.imul(h ^ stream[i + 1], 0x9e3779b1);
      h = Math.imul(h ^ stream[i + 2], 0x85ebca6b);
      h = Math.imul(h ^ stream[i + 3], 0xc2b2ae35);
      shingles.add(mix(h));
    }
    const sorted = Uint32Array.from(shingles).sort();
    result.push({ side, first, count, tokens: stream.length, sketch: sorted.length > SKETCH ? sorted.slice(0, SKETCH) : sorted });
  };
  for (const seg of side.segs) {
    const count = seg.last - seg.first + 1;
    if (count <= 0) continue;
    const run = files[seg.file].prints.changes?.runs[seg.run];
    const other = which === 'before' ? run?.newLines : run?.oldLines;
    if (!run || (other ?? []).filter((line) => line.trim()).length > UNIT_OTHER_LINES) continue;
    unit(seg.first, count);
    // Its paragraphs: lines parted by a blank line.
    let start = seg.first;
    const paragraphs: [number, number][] = [];
    for (let i = seg.first + 1; i <= seg.last + 1; i++)
      if (i > seg.last || side.lines[i].line > side.lines[i - 1].line + 1) {
        paragraphs.push([start, i - start]);
        start = i;
      }
    if (paragraphs.length > 1) for (const [first, n] of paragraphs) unit(first, n);
  }
  return result;
}

/** A pair's line diff: lines compare by text and by indentation relative to their range's first line. */
function lineKeys(side: Side, first: number, count: number): number[] {
  const base = side.lines[first].indent;
  const keys: number[] = [];
  for (let i = first; i < first + count; i++) keys.push(side.lines[i].key ? (mix(side.lines[i].key ^ Math.imul(side.lines[i].indent - base + 4096, 0x27d4eb2d)) | 1) >>> 0 : 0);
  return keys;
}
function keptShare(before: Side, b: number, bLen: number, after: Side, a: number, aLen: number): number {
  const parts = diffArrays(lineKeys(before, b, bLen), lineKeys(after, a, aLen));
  let kept = 0;
  for (const part of parts) if (!part.added && !part.removed) kept += part.count ?? part.value.length;
  return Math.min(kept / bLen, kept / aLen);
}

function similarRanges(files: readonly MoveFile[], before: Side, after: Side, maxPairs: number): { ranges: Range[]; compared: number; capped: boolean } {
  const removed = units(before, files, 'before'),
    added = units(after, files, 'after').sort((x, y) => x.tokens - y.tokens);
  interface Pair {
    from: Unit;
    to: Unit;
    similarity: number;
    matchable: boolean;
  }
  const pairs: Pair[] = [];
  const partners = new Map<Unit, Pair[]>();
  let compared = 0;
  for (const from of removed) {
    const low = from.tokens / RIVAL_RATIO,
      high = from.tokens * RIVAL_RATIO;
    let lo = 0,
      hi = added.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (added[mid].tokens < low) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < added.length && added[i].tokens <= high; i++) {
      if (++compared > maxPairs) return { ranges: [], compared: maxPairs, capped: true };
      const to = added[i];
      const similarity = sketchSimilarity(from.sketch, to.sketch);
      if (similarity < FLOOR) continue;
      const ratio = Math.max(from.tokens, to.tokens) / Math.min(from.tokens, to.tokens);
      const pair = { from, to, similarity, matchable: ratio <= BLOCK_SIZE_RATIO };
      pairs.push(pair);
      for (const u of [from, to]) {
        const list = partners.get(u);
        if (list) list.push(pair);
        else partners.set(u, [pair]);
      }
    }
  }
  const free = (u: Unit) => !anyConsumed(u.side, u.first, u.count);
  const rival = (u: Unit, pair: Pair) => {
    let best = 0;
    for (const other of partners.get(u) ?? []) if (other !== pair && free(other.from) && free(other.to)) best = Math.max(best, other.similarity);
    return best;
  };
  const ranges: Range[] = [];
  pairs.sort((x, y) => y.similarity - x.similarity || y.to.tokens - x.to.tokens);
  for (const pair of pairs) {
    const { from, to, similarity } = pair;
    if (!pair.matchable || similarity < BLOCK_SIMILAR || !free(from) || !free(to)) continue;
    if (similarity - Math.max(rival(from, pair), rival(to, pair)) < BLOCK_MARGIN) continue;
    const B = before.lines,
      A = after.lines;
    if (inPlace(files, B[from.first], A[to.first], A[to.first + to.count - 1])) continue;
    if (keptShare(before, from.first, from.count, after, to.first, to.count) < MIN_KEPT_SHARE) continue;
    take(before, from.first, from.count);
    take(after, to.first, to.count);
    ranges.push({ b: from.first, a: to.first, bLen: from.count, aLen: to.count, exact: false, similarity });
  }
  return { ranges, compared, capped: false };
}

// ── Token marks on edited lines ─────────────────────────────────────────────

const ATOMS = /[\p{L}\p{N}\p{M}_$]+|[^\S\n]+|[^\s\p{L}\p{N}\p{M}_$]/gu;

/** Marks for one edited line pair, by words and single characters, as lib/token-diff.ts paints them. */
export function pairMarks(oldLine: string, newLine: string): [LineMark, LineMark] | undefined {
  if (oldLine.length > MARK_MAX_LINE || newLine.length > MARK_MAX_LINE) return undefined;
  const atoms = (line: string) => [...line.matchAll(ATOMS)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length, blank: !/\S/.test(m[0]) }));
  const o = atoms(oldLine),
    n = atoms(newLine);
  const oc = o.map(() => false),
    nc = n.map(() => false);
  let i = 0,
    j = 0;
  for (const part of diffArrays(
    o.map((a) => a.text),
    n.map((a) => a.text)
  )) {
    const count = part.count ?? part.value.length;
    if (part.removed) for (let k = 0; k < count; k++) oc[i++] = true;
    else if (part.added) for (let k = 0; k < count; k++) nc[j++] = true;
    else {
      i += count;
      j += count;
    }
  }
  const share = (list: typeof o, changed: boolean[]) => {
    let all = 0,
      moved = 0;
    list.forEach((atom, k) => {
      if (atom.blank) return;
      all += atom.end - atom.start;
      if (changed[k]) moved += atom.end - atom.start;
    });
    return all ? moved / all : 0;
  };
  const rewrite = share(o, oc) > REWRITE_SHARE && share(n, nc) > REWRITE_SHARE;
  const spans = (line: string, list: typeof o, changed: boolean[]): LineMark => {
    if (rewrite) return [line.length];
    const result: number[] = [];
    list.forEach((atom, k) => {
      if (!changed[k] || atom.blank) return;
      const last = result.length - 1;
      // Changed atoms join across the spaces between them.
      if (last > 0 && !/\S/.test(line.slice(result[last], atom.start))) result[last] = atom.end;
      else result.push(atom.start, atom.end);
    });
    return [line.length, ...result];
  };
  return [spans(oldLine, o, oc), spans(newLine, n, nc)];
}

// ── The pass ────────────────────────────────────────────────────────────────

const innermost = (scopes: readonly BlockScope[], first: number, last: number) => {
  let best: BlockScope | undefined;
  for (const scope of scopes) if (scope.start <= first && scope.end >= last && (!best || scope.end - scope.start < best.end - best.start)) best = scope;
  return best;
};
/** Whether every line of a definition's signature is a changed line of its side: the definition is new, or went. */
function signatureChanged(changes: FileChanges, side: 'before' | 'after', scope: BlockScope): boolean {
  for (let line = scope.start; line <= scope.signatureEnd; line++) {
    const hit = changes.runs.some((run) => {
      const start = side === 'before' ? run.oldStart : run.newStart;
      const count = side === 'before' ? run.oldLines.length : run.newLines.length;
      return line >= start && line < start + count;
    });
    if (!hit) return false;
  }
  return true;
}
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const calls = (lines: readonly string[], name: string) => {
  if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name)) return false;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_$])${escape(name)}\\s*(?:<[^>()]*>)?\\(`, 'u');
  return lines.some((line) => pattern.test(line));
};

/**
 * The PR's moved blocks, from its files' changes, after the symbol pass: lines its moves hold are left out. Files of
 * one language family must all be read (the caller's job, as for symbols).
 */
export function matchBlocks(
  files: readonly MoveFile[],
  symbolMoves: readonly Pick<SymbolMove, 'from' | 'to'>[] = [],
  limits: { lines?: number; pairs?: number } = {}
): BlocksResult {
  const started = performance.now();
  const result: BlocksResult = { blocks: [], capped: false, compared: 0, ms: 0 };
  const done = () => {
    result.ms = performance.now() - started;
    return result;
  };
  // A file whose lines were not sent may hide a rival: no block of its family matches.
  if (files.some((file) => !file.prints.changes || file.prints.changes.capped)) {
    result.capped = files.some((file) => file.prints.changes?.capped);
    return done();
  }
  const before = readSide(files, 'before'),
    after = readSide(files, 'after');
  const maxLines = limits.lines ?? MAX_BLOCK_LINES;
  if (before.lines.length > maxLines || after.lines.length > maxLines) {
    result.capped = true;
    return done();
  }
  if (!before.lines.length || !after.lines.length) return done();
  const index = new Map(files.map((file, i) => [file.file, i]));
  for (const move of symbolMoves) {
    const from = index.get(move.from.file),
      to = index.get(move.to.file);
    if (from !== undefined) consume(before, from, move.from.start, move.from.end);
    if (to !== undefined) consume(after, to, move.to.start, move.to.end);
  }
  const exact = exactRuns(files, before, after);
  const similar = similarRanges(files, before, after, limits.pairs ?? MAX_BLOCK_PAIRS);
  result.compared = similar.compared;
  result.capped = similar.capped;
  for (const range of [...exact, ...similar.ranges]) result.blocks.push(blockMove(files, before, after, range));
  result.blocks.sort((x, y) => (x.to.file < y.to.file ? -1 : x.to.file > y.to.file ? 1 : x.to.start - y.to.start));
  return done();
}

function blockMove(files: readonly MoveFile[], before: Side, after: Side, range: Range): BlockMove {
  const B = before.lines,
    A = after.lines;
  const first = B[range.b],
    last = B[range.b + range.bLen - 1],
    head = A[range.a],
    tail = A[range.a + range.aLen - 1];
  const fromFile = files[first.file],
    toFile = files[head.file];
  const end = (file: MoveFile, side: 'before' | 'after', start: number, stop: number): BlockEnd => ({
    file: file.file,
    url: file.url,
    headSha: file.headSha,
    path: side === 'before' ? (file.previousPath ?? file.path) : file.path,
    diffPath: file.path,
    side,
    kind: 'block',
    name: '',
    label: '',
    start,
    end: stop,
    signatureEnd: start,
  });
  const from = end(fromFile, 'before', first.line, last.line),
    to = end(toFile, 'after', head.line, tail.line);
  const hashes = (side: Side, firstIndex: number, count: number, start: number, stop: number) => {
    const keys = lineKeys(side, firstIndex, count);
    const out = new Uint32Array(stop - start + 1);
    for (let k = 0; k < count; k++) out[side.lines[firstIndex + k].line - start] = keys[k];
    return out;
  };
  const lines = { before: hashes(before, range.b, range.bLen, from.start, from.end), after: hashes(after, range.a, range.aLen, to.start, to.end) };
  const move: BlockMove = { from, to, exact: range.exact, renamed: false, similarity: range.similarity, commentsChanged: false, block: 'move', lines };
  // Edited lines the line diff pairs get token marks.
  if (!range.exact) {
    const marks: NonNullable<BlockMove['marks']> = { before: [], after: [] };
    const parts = diffArrays(lineKeys(before, range.b, range.bLen), lineKeys(after, range.a, range.aLen));
    let i = range.b,
      j = range.a;
    for (let p = 0; p < parts.length; p++) {
      const part = parts[p];
      const count = part.count ?? part.value.length;
      if (part.removed && parts[p + 1]?.added) {
        const next = parts[p + 1];
        const added = next.count ?? next.value.length;
        for (let k = 0; k < Math.min(count, added); k++) {
          const pair = pairMarks(B[i + k].text, A[j + k].text);
          if (pair) {
            marks.before.push([B[i + k].line, pair[0]]);
            marks.after.push([A[j + k].line, pair[1]]);
          }
        }
        i += count;
        j += added;
        p++;
        continue;
      }
      if (part.removed) i += count;
      else if (part.added) j += count;
      else {
        i += count;
        j += count;
      }
    }
    if (marks.before.length) move.marks = marks;
  }
  // Extract and inline: a block between a function that stays and one that is new, or went, with the call to match.
  const fromChanges = fromFile.prints.changes,
    toChanges = toFile.prints.changes;
  if (fromChanges && toChanges) {
    const fromScope = innermost(fromChanges.scopes.before, from.start, from.end),
      toScope = innermost(toChanges.scopes.after, to.start, to.end);
    if (fromScope && toScope && fromScope.name && toScope.name && fromScope.name !== toScope.name) {
      const fromRun = fromChanges.runs[first.run],
        toRun = toChanges.runs[head.run];
      const fromGone = signatureChanged(fromChanges, 'before', fromScope),
        toNew = signatureChanged(toChanges, 'after', toScope);
      if (toNew && !fromGone && to.start > toScope.signatureEnd && calls(fromRun.newLines, toScope.name)) move.block = 'extract';
      else if (fromGone && !toNew && from.start > fromScope.signatureEnd && calls(toRun.oldLines, fromScope.name)) move.block = 'inline';
      if (move.block !== 'move') move.scopes = { from: fromScope.label, to: toScope.label };
    }
  }
  return move;
}
