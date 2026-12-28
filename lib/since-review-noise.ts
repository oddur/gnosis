import type { GapHunk } from './diff-gaps';
import type { QuietClass } from './noise-switches';
import { blockKey, hidden, noiseLabel, type NoiseFilter } from './semantic-noise';
import { interdiffLines, type InterdiffHunk } from './since-review';
import type { SinceViewedLines } from './since-viewed';

/**
 * Quiet changes in "Changes since your review" (lib/since-review.ts): a reformat pushed after the review is classified
 * as the PR diff's changes are (lib/semantic-noise.ts, in the worker, from the head's text), with the reader's same
 * switches and the same safety rules. A hunk of the PR diff whose only changes since the review are hidden ones folds
 * with the unchanged hunks, and its bar says what it hid. Nothing else changes: a block the comparison did not class,
 * or that a switch the reader left off names, is a real change.
 */

/** The comparison's hunks as the noise comparison reads them: a side with no lines starts where its line would be. */
export function interdiffGapHunks(hunks: readonly InterdiffHunk[]): GapHunk[] {
  return hunks.map((hunk) => ({
    oldStart: hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart,
    newStart: hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart,
    rows: hunk.rows,
    noEofOld: false,
    noEofNew: false,
  }));
}

/** One hidden block of the comparison: the head's lines it sits on, and its class. */
export interface QuietSinceBlock {
  /** First and last new line; a block that only removes sits at the line after it, both ends. */
  range: [number, number];
  /** The block only removes lines. */
  removes: boolean;
  kind: QuietClass;
}
export interface QuietSince {
  /** The real changes since the review, in the head's lines: what marks and folds read. */
  lines: SinceViewedLines;
  /** The hidden blocks, in order. */
  quiet: QuietSinceBlock[];
}

/**
 * Splits the comparison's changes (`hunks`, in the shape `interdiffGapHunks` gives) into the real ones and those the
 * filter hides, by each block's class (`kinds`, by `blockKey`). Undefined when the filter hides none of them: the
 * comparison's own lines stand.
 */
export function quietSince(hunks: readonly GapHunk[], kinds: ReadonlyMap<string, QuietClass>, filter: NoiseFilter): QuietSince | undefined {
  const quiet: QuietSinceBlock[] = [];
  const real: InterdiffHunk[] = [];
  for (const hunk of hunks) {
    let oldLine = hunk.oldStart,
      newLine = hunk.newStart;
    const rows: InterdiffHunk['rows'] = [];
    for (let i = 0; i < hunk.rows.length; ) {
      if (hunk.rows[i].type === ' ') {
        rows.push(hunk.rows[i]);
        oldLine++;
        newLine++;
        i++;
        continue;
      }
      // One change block, keyed by where it starts on both sides, as the comparison keys it.
      const start = { oldStart: oldLine, newStart: newLine };
      let end = i;
      let added = 0;
      while (end < hunk.rows.length && hunk.rows[end].type !== ' ') {
        if (hunk.rows[end].type === '+') added++;
        end++;
      }
      const block = hunk.rows.slice(i, end);
      const kind = kinds.get(blockKey(start));
      if (kind && hidden(kind, filter)) {
        quiet.push({ kind, range: added ? [newLine, newLine + added - 1] : [newLine, newLine], removes: !added });
        // A hidden block reads as unchanged: its new lines stay as context, its removed lines go.
        for (const row of block) if (row.type === '+') rows.push({ type: ' ', text: row.text });
      } else rows.push(...block);
      oldLine += block.length - added;
      newLine += added;
      i = end;
    }
    real.push({ oldStart: hunk.oldStart, oldLines: 0, newStart: hunk.newStart, newLines: 0, context: '', rows });
  }
  if (!quiet.length) return undefined;
  return { lines: interdiffLines(real), quiet };
}

/** The hidden blocks a fold's hunks hold, by their new lines: how many hunks, and their label ("Line breaks only"). */
export function quietInFold(quiet: readonly QuietSinceBlock[] | undefined, ranges: readonly (readonly [number, number])[]): { hunks: number; label: string } | undefined {
  if (!quiet?.length) return undefined;
  const kinds: QuietClass[] = [];
  let hunks = 0;
  for (const [first, last] of ranges) {
    // The same rule as a change in a hunk (lib/since-review.ts `hunkChangedSince`): inside it, or right below it.
    const within = quiet.filter((block) => (block.removes ? block.range[0] >= first && block.range[0] <= last + 1 : block.range[0] <= last && block.range[1] >= first));
    if (!within.length) continue;
    hunks++;
    kinds.push(...within.map((block) => block.kind));
  }
  return hunks ? { hunks, label: noiseLabel(kinds) } : undefined;
}
