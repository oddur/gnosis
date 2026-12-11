import { HUNK_TAGS, LOOK_CLOSELY_TAGS, hunkTagInfo, type HunkTag, type LookCloselyCount } from './hunk-tags';
import type { SnapshotSection } from './explanation-snapshot';

/**
 * An exported explanation's count line (lib/hunk-tags.ts `lookCloselyCounts`), from the tags its hunks carry: the same
 * tags in the same order as the tab's. A target's `run` is the file's index in its section, and `filePath` its path.
 */
export function snapshotLookClosely(sections: readonly Pick<SnapshotSection, 'files'>[]): LookCloselyCount[] {
  const targets = new Map<HunkTag, LookCloselyCount['targets']>();
  sections.forEach((section, index) =>
    section.files.forEach((file, run) => {
      for (const hunk of file.hunks) {
        const tag = hunk.tag;
        if (!tag?.at || !LOOK_CLOSELY_TAGS.includes(tag.tag)) continue;
        const list = targets.get(tag.tag) ?? [];
        list.push({ section: index + 1, filePath: file.path, run, at: tag.at });
        targets.set(tag.tag, list);
      }
    })
  );
  return HUNK_TAGS.flatMap(({ id }) => {
    const list = targets.get(id);
    return list?.length ? [{ tag: id, label: hunkTagInfo(id).label, count: list.length, targets: list }] : [];
  });
}
