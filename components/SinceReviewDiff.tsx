import { createContext, Fragment } from 'react';
import { GitCompareArrows } from 'lucide-react';
import type { SinceViewedLines } from '../lib/since-viewed';
import type { InterdiffHunk } from '../lib/since-review';
import type { QuietSinceBlock } from '../lib/since-review-noise';

/**
 * "Changes since your review" in a diff (lib/since-review.ts), shared by Changes and the Explanation's diffs through
 * ChangesDiff (diff parity). A surface that shows the changes gives this context: `fold` folds the hunks that did not
 * change since the review. Without it, the diff is as it always is.
 */
export const SinceReviewDiffContext = createContext<{ fold: boolean } | undefined>(undefined);

/** One file's comparison as the diff reads it (components/useDiffFileModel.tsx). */
export interface SinceReviewFile {
  /** The comparison's hunks: what "Only what changed" shows. */
  hunks: readonly InterdiffHunk[];
  /** Its real changes in the head's numbers: marked as the since-viewed lines are. Hidden quiet changes are left out. */
  lines: SinceViewedLines;
  /** The comparison's changes the noise switches hide (lib/since-review-noise.ts): their hunks fold, and say so. */
  quiet?: readonly QuietSinceBlock[];
  fold: boolean;
  /** Changes none of the PR file's hunks touch, against all of them (lib/since-review.ts `outsideOfFile`). */
  outside: readonly InterdiffHunk[];
}
/** A file the comparison does not list: nothing in it changed since the review. */
export const UNCHANGED_SINCE: SinceViewedLines = { kind: 'lines', changed: new Set(), runs: [], removed: [] };

const hunks = (count: number) => `${count.toLocaleString()} unchanged ${count === 1 ? 'hunk' : 'hunks'}`;
const hunkWord = (count: number) => (count === 1 ? 'hunk' : 'hunks');
/**
 * The bar's words: "3 unchanged hunks", or with hunks whose only changes since the review are hidden quiet ones,
 * "2 unchanged hunks · 1 hunk with line breaks only" ("1 hunk with spaces only" when every hunk is quiet).
 */
export function foldWords(count: number, quiet?: { hunks: number; label: string }): string[] {
  if (!quiet?.hunks) return [hunks(count)];
  const rest = count - quiet.hunks;
  const changes = `${quiet.hunks.toLocaleString()} ${hunkWord(quiet.hunks)} with ${quiet.label.charAt(0).toLowerCase()}${quiet.label.slice(1)}`;
  return rest > 0 ? [hunks(rest), changes] : [changes];
}
const lines = (count: number) => `${count.toLocaleString()} more ${count === 1 ? 'line' : 'lines'}`;

/**
 * Hunks that did not change since the review, folded into one bar with the lines they span: "3 unchanged hunks ·
 * L37–392 · Show". It takes the place of the header above them, and of the file's trailing lines when the run ends
 * the file ("1 unchanged hunk · 358 more lines · L60–420 · Show"): one bar, one action.
 */
export function UnchangedHunksBar({
  count,
  after,
  before,
  trailing,
  cover,
  quiet,
  onShow,
}: {
  count: number;
  after: readonly [number, number];
  before: readonly [number, number];
  /** The run ends the file: the lines after its last hunk, when the patch says how many. */
  trailing?: { hidden?: number };
  /** Every line the bar stands for, with the unchanged lines around its hunks that it took in. */
  cover?: { after: readonly [number, number]; before: readonly [number, number] };
  /** Hunks of the run whose only changes since the review are hidden quiet ones, and their label. */
  quiet?: { hunks: number; label: string };
  onShow: () => void;
}) {
  const words = foldWords(count, quiet);
  const end = trailing?.hidden !== undefined ? after[1] + trailing.hidden : after[1];
  const range = end > after[0] ? `L${after[0]}–${end}` : `L${after[0]}`;
  const spoken = end > after[0] ? `lines ${after[0]} to ${end}` : `line ${after[0]}`;
  const more = trailing ? (trailing.hidden !== undefined ? lines(trailing.hidden) : 'more lines') : undefined;
  return (
    <div
      className="diff-gap"
      role="group"
      aria-label={`${words.join(', ')} since your review${more ? `, and ${more}` : ''}, ${spoken}`}
      data-trailing=""
      data-since-review-fold={count}
      data-since-review-fold-trailing={trailing ? '' : undefined}
      data-since-review-fold-quiet={quiet?.hunks || undefined}
      // A jump into its lines, or the lines around them it took in, opens it, as one into a quiet change's does
      // (lib/diff-here.ts `openQuietLine`; `Infinity` for the file's end when the patch does not say where it is).
      data-noise-bar="unchanged since your review"
      data-noise-after={(cover?.after ?? after).join('-')}
      data-noise-before={(cover?.before ?? before).join('-')}
    >
      <span className="diff-gap-trailing">
        <span className="diff-noise-label">{words[0]}</span>
        {words.slice(1).map((word) => (
          <Fragment key={word}>
            <span className="diff-gap-dot" aria-hidden="true">
              ·
            </span>
            <span className="diff-gap-count" data-since-review-fold-quiet-label="">
              {word}
            </span>
          </Fragment>
        ))}
        {more && (
          <>
            <span className="diff-gap-dot" aria-hidden="true">
              ·
            </span>
            <span className="diff-gap-count">{more}</span>
          </>
        )}
        <span className="diff-gap-dot" aria-hidden="true">
          ·
        </span>
        <span className="diff-gap-range" aria-hidden="true">
          {range}
        </span>
        <span className="diff-gap-dot" aria-hidden="true">
          ·
        </span>
        <button
          type="button"
          className="diff-context-button diff-gap-text"
          data-noise-show=""
          data-since-review-show=""
          title={quiet?.hunks ? 'Show the hunks with no real change since your review' : 'Show the hunks that did not change since your review'}
          onClick={onShow}
        >
          Show
        </button>
      </span>
    </div>
  );
}

/**
 * A changed hunk's switch between the PR diff and only what changed since the review, in the hunk's header beside
 * its "Go to change". `o` presses the first one on screen (lib/use-diff-layout-shortcuts.ts).
 */
export function OnlyChangedToggle({ pressed, onToggle }: { pressed: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className="diff-context-button since-review-only"
      aria-pressed={pressed}
      data-since-review-only=""
      title={pressed ? 'Show this hunk as in the PR diff (O)' : 'Show only what changed since your review (O)'}
      onClick={onToggle}
    >
      <GitCompareArrows size={13} aria-hidden="true" />
      Only what changed
    </button>
  );
}

/** Above each hunk of only what changed, on the code surface: where it is. "Since your review · L3–5". */
export function InterdiffLabel({ range, spoken }: { range: string; spoken: string }) {
  return (
    <div className="diff-gap since-review-interdiff-label" data-since-review-interdiff-label="">
      <span className="diff-gap-trailing">
        <span className="diff-noise-label">Since your review</span>
        <span className="diff-gap-dot" aria-hidden="true">
          ·
        </span>
        <span className="diff-gap-range" title={spoken}>
          <span aria-hidden="true">{range}</span>
          <span className="sr-only">{spoken}</span>
        </span>
      </span>
    </div>
  );
}

/** Two lists of rows are the same change: "Only what changed" would show what the PR diff shows. */
export function sameChange(a: readonly { type: string; text: string }[], b: readonly { type: string; text: string }[]): boolean {
  const changed = (rows: readonly { type: string; text: string }[]) => rows.filter((row) => row.type !== ' ');
  const x = changed(a),
    y = changed(b);
  return x.length === y.length && x.every((row, i) => row.type === y[i].type && row.text === y[i].text);
}
