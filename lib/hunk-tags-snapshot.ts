import { lookCloselyFrom, type LookCloselyCount } from './hunk-tags';
import type { SnapshotSection } from './explanation-snapshot';

/**
 * An exported explanation's count line (lib/hunk-tags.ts `lookCloselyFrom`), from the tags its drawn hunks carry: the
 * tab's count, by the same rule. A target's `run` is the file's index in its section, and `filePath` its path.
 */
export function snapshotLookClosely(sections: readonly Pick<SnapshotSection, 'files'>[]): LookCloselyCount[] {
  return lookCloselyFrom(
    sections.flatMap((section, index) =>
      section.files.flatMap((file, run) =>
        file.hunks.map((hunk) => ({
          section: index + 1,
          filePath: file.path,
          run,
          ...(hunk.tag ? { tag: { entry: { tag: hunk.tag.tag }, ...(hunk.tag.at ? { at: hunk.tag.at } : {}) } } : {}),
        }))
      )
    )
  );
}
