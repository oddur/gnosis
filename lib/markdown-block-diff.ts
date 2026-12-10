import { diffArrays } from 'diff';

/**
 * How a changed Markdown block shows its edit. `words` interleaves struck and inserted words in one block; `blocks`
 * shows the whole old block, then the whole new one; `auto` picks per block with `prefersWholeBlock`.
 */
export type MarkdownDiffStyle = 'auto' | 'words' | 'blocks';
export const markdownDiffStyles: readonly MarkdownDiffStyle[] = ['auto', 'words', 'blocks'];
export const isMarkdownDiffStyle = (value: unknown): value is MarkdownDiffStyle =>
  markdownDiffStyles.includes(value as MarkdownDiffStyle);

export interface WordChangeStats {
  /** Words on both sides together. */
  words: number;
  removed: number;
  added: number;
  /** Separate stretches of change, so a removal and the addition beside it count once. */
  runs: number;
  /** Removed plus added words, as a share of `words`. */
  ratio: number;
}

/** A block with this share of its words changed reads better as old block, then new block. */
export const WHOLE_BLOCK_RATIO = 0.4;
/** Many scattered edits also read badly when interleaved, even below `WHOLE_BLOCK_RATIO`. */
export const WHOLE_BLOCK_RUNS = 4;
export const WHOLE_BLOCK_RUNS_RATIO = 0.25;
/** Below this many changed words on either side, the inline view is always readable ("three" → "five"). */
export const WHOLE_BLOCK_MIN_WORDS = 3;

const words = (value: string) => value.split(/\s+/).filter(Boolean);

export function wordChangeStats(before: string, after: string): WordChangeStats {
  const a = words(before),
    b = words(after);
  const total = a.length + b.length;
  // A pathological block gives up: treat it as entirely rewritten.
  const parts = diffArrays(a, b, { timeout: 50, maxEditLength: 4000 }) ?? [
    { value: a, count: a.length, removed: true, added: false },
    { value: b, count: b.length, removed: false, added: true },
  ];
  let removed = 0,
    added = 0,
    runs = 0,
    inRun = false;
  for (const part of parts) {
    if (!part.added && !part.removed) {
      inRun = false;
      continue;
    }
    if (part.removed) removed += part.value.length;
    else added += part.value.length;
    if (!inRun) runs++;
    inRun = true;
  }
  return { words: total, removed, added, runs, ratio: total ? (removed + added) / total : 0 };
}

/** Whether a changed block shows as whole old and new blocks rather than interleaved word changes. */
export function prefersWholeBlock(stats: WordChangeStats, style: MarkdownDiffStyle = 'auto'): boolean {
  if (!stats.removed && !stats.added) return false;
  if (style !== 'auto') return style === 'blocks';
  if (Math.max(stats.removed, stats.added) < WHOLE_BLOCK_MIN_WORDS) return false;
  return stats.ratio >= WHOLE_BLOCK_RATIO || (stats.runs >= WHOLE_BLOCK_RUNS && stats.ratio >= WHOLE_BLOCK_RUNS_RATIO);
}
