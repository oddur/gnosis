import { imageMimeType } from './review-images';
import type { Slide } from './types';
import { sectionPartSeen, togglePart, type FileParts } from './viewed-parts';

/**
 * A whole explanation section marked viewed at once. The section's files are the ones its code column shows: the files
 * of its hunks, and images it lists without hunks (SlideView's blocks). With Focused sections (#564) the section marks
 * its part of each file, as each block's checkbox does, and a file becomes Viewed only when all its parts are seen.
 * Without them it marks the files. Either way it goes through the same marks as the per-file checkboxes.
 */

/** The files a section's code column shows, in order, once each. */
export function sectionFiles(slide: Pick<Slide, 'diffHunks' | 'affectedFiles'>): string[] {
  const files = new Set(slide.diffHunks.map((hunk) => hunk.filePath));
  for (const filePath of slide.affectedFiles) if (imageMimeType(filePath)) files.add(filePath);
  return [...files];
}

/** Whether a section reads viewed: every file (or its part of it) seen, some, or none. Empty for a section without files. */
export type SectionViewedState = 'all' | 'some' | 'none' | 'empty';

export function sectionViewedState(
  files: readonly string[],
  parts: ReadonlyMap<string, FileParts> | undefined,
  section: number,
  seen: ReadonlySet<string>,
  viewed: (filePath: string) => boolean
): SectionViewedState {
  if (!files.length) return 'empty';
  const count = files.filter((filePath) => sectionPartSeen(parts?.get(filePath), section, seen, viewed(filePath))).length;
  return count === files.length ? 'all' : count ? 'some' : 'none';
}

/**
 * The section's checkbox changed: each of its files' boxes changed the same way, one after another (togglePart), so a
 * file that completes is viewed and an un-seen part un-views its file, as by hand. Returns the seen units after it and
 * the Viewed marks to set.
 */
export function toggleSection(
  parts: ReadonlyMap<string, FileParts> | undefined,
  files: readonly string[],
  section: number,
  next: boolean,
  seen: ReadonlySet<string>,
  viewed: (filePath: string) => boolean
): { seen: Set<string>; viewed: Map<string, boolean> } {
  let units = new Set(seen);
  const marks = new Map<string, boolean>();
  const now = (filePath: string) => marks.get(filePath) ?? viewed(filePath);
  for (const filePath of files) {
    const result = togglePart(parts, filePath, section, next, units, now);
    units = result.seen;
    for (const [path, value] of result.viewed) marks.set(path, value);
  }
  // A mark that ends where it started changes nothing.
  for (const [path, value] of marks) if (viewed(path) === value) marks.delete(path);
  return { seen: units, viewed: marks };
}

/** What a section change did, so Shift+V can take it back: the units it saw or unsaw, and the marks it set. */
export interface SectionChange {
  section: number;
  added: string[];
  removed: string[];
  viewed: Map<string, boolean>;
}

export function sectionChange(
  section: number,
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
  viewed: ReadonlyMap<string, boolean>
): SectionChange {
  return {
    section,
    added: [...after].filter((unit) => !before.has(unit)),
    removed: [...before].filter((unit) => !after.has(unit)),
    viewed: new Map(viewed),
  };
}

/** The change taken back: the seen units and the Viewed marks as they were before it. */
export function revertSectionChange(change: SectionChange, seen: ReadonlySet<string>) {
  const units = new Set(seen);
  for (const unit of change.added) units.delete(unit);
  for (const unit of change.removed) units.add(unit);
  return { seen: units, viewed: new Map([...change.viewed].map(([path, value]) => [path, !value] as const)) };
}

/** Whether a change did anything. */
export const sectionChanged = (change: SectionChange) =>
  change.added.length > 0 || change.removed.length > 0 || change.viewed.size > 0;

/**
 * Whether the marks are still what a change set: every unit it saw still seen, every unit it unsaw still unseen, and
 * every file it marked still marked so. A file changed by hand since then fails it, and Shift+V leaves it alone rather
 * than undo the hand change too.
 */
export function sectionChangeIntact(
  change: SectionChange,
  seen: ReadonlySet<string>,
  viewed: (filePath: string) => boolean
): boolean {
  return (
    change.added.every((unit) => seen.has(unit)) &&
    change.removed.every((unit) => !seen.has(unit)) &&
    [...change.viewed].every(([path, value]) => viewed(path) === value)
  );
}

/**
 * The section V marks: the one being read. Focus does not follow the scroll, so a section that holds focus counts only
 * when it is the one being read, or when it is on screen below it with the document scrolled to its end (a short last
 * section never reaches the reading line).
 */
export function sectionForViewedKey(
  reading: number,
  focused: { section: number; visible: boolean } | undefined,
  atEnd: boolean
): number {
  if (focused && focused.visible && focused.section > reading && atEnd) return focused.section;
  return reading;
}
