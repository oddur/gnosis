import { createContext } from 'react';
import { GitCompareArrows } from 'lucide-react';
import type { SinceViewedLines } from '../lib/since-viewed';
import type { InterdiffHunk } from '../lib/since-review';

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
  /** Its lines in the head's numbers: marked as the since-viewed lines are. */
  lines: SinceViewedLines;
  fold: boolean;
  /** Changes none of the PR file's hunks touch, against all of them (lib/since-review.ts `outsideOfFile`). */
  outside: readonly InterdiffHunk[];
}
/** A file the comparison does not list: nothing in it changed since the review. */
export const UNCHANGED_SINCE: SinceViewedLines = { kind: 'lines', changed: new Set(), runs: [], removed: [] };

const hunks = (count: number) => `${count.toLocaleString()} unchanged ${count === 1 ? 'hunk' : 'hunks'}`;

/** Hunks that did not change since the review, folded into one bar: "3 unchanged hunks · Show". */
export function UnchangedHunksBar({
  count,
  after,
  before,
  onShow,
}: {
  count: number;
  after: readonly [number, number];
  before: readonly [number, number];
  onShow: () => void;
}) {
  return (
    <div
      className="diff-gap"
      role="group"
      aria-label={`${hunks(count)} since your review`}
      data-trailing=""
      data-since-review-fold={count}
      // A jump into its lines opens it, as one into a quiet change's does (lib/diff-here.ts `openQuietLine`).
      data-noise-bar="unchanged since your review"
      data-noise-after={after.join('-')}
      data-noise-before={before.join('-')}
    >
      <span className="diff-gap-trailing">
        <span className="diff-noise-label">{hunks(count)} since your review</span>
        <span className="diff-gap-dot" aria-hidden="true">
          ·
        </span>
        <button type="button" className="diff-context-button diff-gap-text" data-noise-show="" data-since-review-show="" onClick={onShow}>
          Show
        </button>
      </span>
    </div>
  );
}

/** A changed hunk's switch between the PR diff and the comparison since the review. */
export function OnlyChangedToggle({ pressed, onToggle }: { pressed: boolean; onToggle: () => void }) {
  return (
    <div className="since-review-hunk-bar">
      <button
        type="button"
        className="diff-context-button since-review-only"
        aria-pressed={pressed}
        data-since-review-only=""
        title={pressed ? 'Show this hunk as in the PR diff' : 'Show only what changed since your review'}
        onClick={onToggle}
      >
        <GitCompareArrows size={13} aria-hidden="true" />
        Only what changed
      </button>
    </div>
  );
}

/**
 * The comparison's hunks as plain diff rows, in the head's and the baseline's line numbers. The same rows in Changes
 * and in the Explanation.
 */
export function InterdiffView({ hunks: list, label }: { hunks: readonly InterdiffHunk[]; label: string }) {
  return (
    <div className="since-review-interdiff" role="group" aria-label={label} data-since-review-interdiff="">
      {list.length === 0 ? (
        <p className="since-review-interdiff-empty">No line changed here since your review.</p>
      ) : (
        list.map((hunk, index) => {
          let oldLine = hunk.oldStart,
            newLine = hunk.newStart;
          return (
            <table key={`${hunk.oldStart}:${hunk.newStart}:${index}`} className="since-review-interdiff-hunk">
              <tbody>
                <tr className="since-review-interdiff-header">
                  <td colSpan={3}>{`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@ ${hunk.context}`.trimEnd()}</td>
                </tr>
                {hunk.rows.map((row, i) => {
                  const old = row.type === '+' ? '' : oldLine++;
                  const now = row.type === '-' ? '' : newLine++;
                  return (
                    <tr key={i} data-row={row.type === '+' ? 'added' : row.type === '-' ? 'removed' : 'context'}>
                      <td className="since-review-interdiff-number">{old}</td>
                      <td className="since-review-interdiff-number">{now}</td>
                      <td className="since-review-interdiff-code">
                        <span aria-hidden="true">{row.type}</span>
                        {row.text}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          );
        })
      )}
    </div>
  );
}
