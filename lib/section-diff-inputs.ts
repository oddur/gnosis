/**
 * A section's code column as SlideView and ReviewDiff cut it: its file blocks, their slices cut to their ranges, and
 * the hunks each draws. The export draws these (lib/explanation-snapshot-build.ts), and the tab's count line counts
 * them (lib/hunk-tags-reader.ts), so both see the hunks the tab's code columns show. Pure, and light: no renderer.
 */
import type { DiffHunk, InlineExplanation, ReviewGuide, Slide } from './types';
import { normalizeInlineExplanations } from './inline-explanations';
import type { ElsewhereChange, GapHunk, HiddenChange } from './diff-gaps';
import { sliceOwners, rangeBlockHunks, type SliceOwners } from './explanation-ranges';
import { elsewhereChanges, groupSlideHunks } from './slide-file-groups';
import { LFS_VERSION } from './git-lfs';
import { reviewGapHunks } from './review-gap-hunks';
import { DEFAULT_DIFF_APPEARANCE, diffContextLines, reviewFileStatus, type DiffAppearance } from './review-diff';
import { imageMimeType } from './review-images';
import { sourceForPath } from './workbench';
import { showHiddenCharacters } from './visible-characters';
import type { SnapshotDiffInput } from './explanation-snapshot-build';
import type { SnapshotFile } from './explanation-snapshot';

/**
 * An older explanation's line notes on a section (lib/inline-explanations.ts), checked against its saved hunks as the
 * tab checks them (components/SlideView.tsx): a note whose code no longer matches its line is never shown.
 */
export function sectionLineNotes(review: Pick<ReviewGuide, 'changedFiles'>, slide: Pick<Slide, 'inlineExplanations' | 'diffHunks'>): InlineExplanation[] {
  return normalizeInlineExplanations(slide.inlineExplanations, slide.diffHunks, review.changedFiles);
}

export const isStatus = (value: unknown): value is SnapshotFile['status'] =>
  value === 'added' || value === 'deleted' || value === 'modified' || value === 'renamed';

/** A stack's file paths carry their PR's prefix; the reader shows the path in its repository. */
export const displayPath = (review: ReviewGuide, filePath: string) => sourceForPath(review, filePath).path;

/** The file blocks a section's code column shows, cut as SlideView and ReviewDiff cut them. */
export function sectionDiffInputs(
  review: ReviewGuide,
  slide: Slide,
  section: number,
  theme: (hunks: readonly DiffHunk[]) => string,
  appearance: DiffAppearance = DEFAULT_DIFF_APPEARANCE,
  /** Where every slice of the explanation shows: computed once per review by a caller that cuts every section. */
  owners: SliceOwners = sliceOwners(review.slides)
): SectionDiffInput[] {
  const context = diffContextLines(appearance);
  const metadata = new Map(review.changedFiles?.map((file) => [file.filename, file]));
  // Each block's slices cut to their ranges (#563), and the changes its file's other blocks show, as SlideView has them.
  const groups = groupSlideHunks(slide.diffHunks).map((group) => {
    const ranged = rangeBlockHunks(group.hunks, { context, owners, section });
    return { ...group, hunks: ranged.hunks, hidden: ranged.hidden };
  });
  const elsewhere = elsewhereChanges(groups, (filePath) => metadata.get(filePath)?.status);
  const lineNotes = sectionLineNotes(review, slide);
  return groups.flatMap((group) => {
    if (imageMimeType(group.filePath)) return [];
    const known = metadata.get(group.filePath);
    const status = reviewFileStatus(known?.status, group.hunks);
    // Review checks stay in view with context around them, as in the tab (components/SlideView.tsx `pinnedLines`), and
    // so do the lines of an older explanation's line notes (ReviewDiff's pins), shown as Inline explanations are by default.
    const pins = [
      ...(slide.reviewChecks ?? [])
        .filter((check) => check.filePath === group.filePath && check.startLine != null)
        .map((check) => ({ line: check.startLine as number })),
      ...lineNotes.filter((note) => note.filePath === group.filePath).map((note) => ({ line: note.line, side: note.side })),
    ];
    const shown = reviewGapHunks(group.hunks, { status, context, pins });
    if (!shown.hunks.length) return [];
    return [
      {
        path: displayPath(review, group.filePath),
        // The diff's own path and patch (ReviewDiff `saved.patch`), for its breadcrumbs and names.
        filePath: group.filePath,
        // Which block of the file it is in the section, as SlideView numbers them (`data-file-run`).
        run: group.run,
        patch: shown.patch,
        ...(known?.previousFilename ? { previousPath: displayPath(review, known.previousFilename) } : {}),
        ...(isStatus(status) ? { status } : {}),
        theme: theme(group.hunks),
        // Bidi controls and invisible characters show as markers, in the highlighted code too (lib/visible-characters.ts).
        hunks: shown.hunks.map((hunk) => ({ ...hunk, rows: hunk.rows.map((row) => ({ ...row, text: showHiddenCharacters(row.text) })) })),
        gapHunks: shown.hunks,
        hidden: group.hidden,
        ...(elsewhere.get(group.key)?.length ? { elsewhere: elsewhere.get(group.key) } : {}),
        // ReviewDiff's rule: added, deleted and LFS files reveal nothing between their hunks.
        expandable: status !== 'added' && status !== 'deleted' && !group.hunks.some((hunk) => hunk.content.includes(LFS_VERSION)),
      },
    ];
  });
}

/** A section's file block as the builder takes it: what the renderer draws, and what its gaps and outline read. */
export type SectionDiffInput = SnapshotDiffInput & {
  previousPath?: string;
  /** The diff's own path (a stack's carries its PR's prefix) and its shown hunks' patch. */
  filePath: string;
  run: number;
  patch: string;
  /** The shown hunks as ReviewDiff has them, before hidden characters become markers: what its gaps and outline read. */
  gapHunks: GapHunk[];
  /** The changes the block leaves out between its slices, and where each went (lib/explanation-ranges.ts). */
  hidden: HiddenChange[];
  /** The changes its file's other blocks in the section show (lib/slide-file-groups.ts `elsewhereChanges`). */
  elsewhere?: ElsewhereChange[];
  expandable: boolean;
};
