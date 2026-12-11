import { sectionDiffInputs } from './section-diff-inputs';
import { sliceOwners } from './explanation-ranges';
import { lookCloselyFrom, slideTagPlaces, viewHunkTag, type HunkTagEntry, type LookCloselyCount } from './hunk-tags';
import type { DiffAppearance } from './review-diff';
import type { ReviewGuide } from './types';

/**
 * The Explanation tab's count line (lib/hunk-tags.ts `lookCloselyFrom`): the hunks each section's code column draws,
 * cut as SlideView and ReviewDiff cut them (lib/section-diff-inputs.ts, which the export draws too), each with the tag its chip shows
 * (`viewHunkTag`, with the same file rule). So the count line agrees with the chips, and with the export's.
 */
export function reviewLookClosely(
  review: ReviewGuide,
  appearance: DiffAppearance | undefined,
  fileRule: (filePath: string) => HunkTagEntry | undefined
): LookCloselyCount[] {
  const owners = sliceOwners(review.slides);
  return lookCloselyFrom(
    review.slides.flatMap((slide, index) => {
      if (slide.draftStatus || !slide.diffHunks.length) return [];
      const places = slideTagPlaces(slide);
      return sectionDiffInputs(review, slide, index + 1, () => '', appearance, owners).flatMap((input) =>
        input.gapHunks.map((hunk) => ({
          section: index + 1,
          filePath: input.filePath,
          run: input.run,
          tag: hunk.rows.some((row) => row.type !== ' ')
            ? viewHunkTag({ fileRule: fileRule(input.filePath), places: places.get(input.filePath), hunk })
            : undefined,
        }))
      );
    })
  );
}
