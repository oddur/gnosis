import { imageMimeType } from './review-images';
import { groupSlideHunks } from './slide-file-groups';
import type { Slide } from './types';
import { partCheckbox, sectionPartSeen, togglePart, type FileParts } from './viewed-parts';

/**
 * Viewed & next in the Explanation: a file block's button (and V, with focus in the block) marks the section's part of
 * the file seen, as its Viewed checkbox does, then goes to the next unread block in reading order. Changes' Viewed &
 * next does the same for files (components/PrFileInspection.tsx).
 */

/** A file block in the Explanation's code column: its section, its file, and which block of the file it is there. */
export interface ReadingBlock {
  section: number;
  filePath: string;
  run: number;
}

/**
 * Every file block, in reading order: sections in order, and in each the blocks its code column shows (SlideView's
 * blocks: its hunks grouped by file, then images it lists without hunks).
 */
export function readingBlocks(slides: readonly Pick<Slide, 'diffHunks' | 'affectedFiles' | 'draftStatus'>[]): ReadingBlock[] {
  return slides.flatMap((slide, index) => {
    const section = index + 1;
    // A section still being written draws no code (ReviewPage's renderCode): nothing there to go to.
    if (slide.draftStatus) return [];
    const blocks: ReadingBlock[] = groupSlideHunks(slide.diffHunks).map(({ filePath, run }) => ({ section, filePath, run }));
    for (const filePath of slide.affectedFiles)
      if (imageMimeType(filePath) && !blocks.some((block) => block.filePath === filePath))
        blocks.push({ section, filePath, run: 0 });
    return blocks;
  });
}

/**
 * Where Viewed & next goes from `from`: the next block `unread` says is unread after it in reading order. Never back:
 * past the last one there is no `block`, and `earlier` counts the unread parts (a file in a section) before it, the
 * first of them `first`, for an explicit "Go to first". Blocks of `from`'s file in its section share its part, so they
 * are never next.
 */
export function nextUnreadBlock(
  blocks: readonly ReadingBlock[],
  from: ReadingBlock,
  unread: (block: ReadingBlock) => boolean
): ViewedNext {
  const same = (block: ReadingBlock) => block.section === from.section && block.filePath === from.filePath;
  const index = blocks.findIndex((block) => same(block) && block.run === from.run);
  // A block not in the list (its section's blocks changed) is placed by its section: its section's blocks count as
  // after it, so none is passed over, and earlier sections' as before it.
  const after = index < 0 ? blocks.filter((block) => block.section >= from.section) : blocks.slice(index + 1);
  const before = index < 0 ? blocks.filter((block) => block.section < from.section) : blocks.slice(0, index);
  const block = after.find((candidate) => !same(candidate) && unread(candidate));
  if (block) return { block, earlier: 0 };
  const behind = before.filter((candidate) => !same(candidate) && unread(candidate));
  const parts = new Set(behind.map((candidate) => `${candidate.section}\u0000${candidate.filePath}`));
  return { earlier: parts.size, first: behind[0] };
}

/** Viewed & next's way on: the next unread block, or at the end, how many unread parts are behind and the first. */
export interface ViewedNext {
  block?: ReadingBlock;
  earlier: number;
  first?: ReadingBlock;
}

/**
 * Whether a block is unread: its section's part is not seen and its file is not Viewed. Code no section shows ("rest
 * in Changes") does not keep a block unread: it is finished in Changes, and nothing here goes there. A block whose
 * section owns no part of the file can't be marked here, so it is never unread.
 */
export function unreadBlock(
  parts: ReadonlyMap<string, FileParts> | undefined,
  seen: ReadonlySet<string>,
  viewed: (filePath: string) => boolean
) {
  return ({ section, filePath }: ReadingBlock) => {
    const file = parts?.get(filePath);
    const isViewed = viewed(filePath);
    return !sectionPartSeen(file, section, seen, isViewed) && !partCheckbox(file, section, seen, isViewed).readOnly;
  };
}

/** The first unread block in reading order, for "Go to first"; undefined when every block is read. */
export const firstUnreadBlock = (
  blocks: readonly ReadingBlock[],
  parts: ReadonlyMap<string, FileParts> | undefined,
  seen: ReadonlySet<string>,
  viewed: (filePath: string) => boolean
): ReadingBlock | undefined => blocks.find(unreadBlock(parts, seen, viewed));

/**
 * Viewed & next on a block: the seen units and Viewed marks after marking the block's part (togglePart, as its checkbox
 * does), and where to go on by them (nextUnreadBlock).
 */
export function viewedAndNext(
  parts: ReadonlyMap<string, FileParts> | undefined,
  blocks: readonly ReadingBlock[],
  from: ReadingBlock,
  seen: ReadonlySet<string>,
  viewed: (filePath: string) => boolean
): { seen: Set<string>; viewed: Map<string, boolean>; next: ViewedNext } {
  const result = togglePart(parts, from.filePath, from.section, true, seen, viewed);
  const now = (filePath: string) => result.viewed.get(filePath) ?? viewed(filePath);
  return { ...result, next: nextUnreadBlock(blocks, from, unreadBlock(parts, result.seen, now)) };
}

type Box = { top: number; bottom: number };
/** The parts of the DOM focusedViewedNext reads, so a test can stand in for them. */
export interface FocusedNode {
  closest(selector: string): { querySelector(selector: string): { click(): void } | null; getBoundingClientRect(): Box } | null;
}

/**
 * The Viewed & next button V presses: the one of the file block holding focus (Viewed & next leaves focus on the next
 * block's button), while the block shows in the document's view. V then does exactly what the button does, its block
 * folding included. A block without the button (its Viewed mark is read-only there, or it can't be marked) has none,
 * and neither has a block scrolled away (focus does not follow a scroll): V marks the section being read instead.
 */
export function focusedViewedNext(
  focused: FocusedNode | null | undefined,
  view: { getBoundingClientRect(): Box }
): { click(): void } | undefined {
  const block = focused?.closest('.review-file-group[data-file-path]');
  const button = block?.querySelector('[data-viewed-next]');
  if (!block || !button) return undefined;
  const box = block.getBoundingClientRect();
  const bounds = view.getBoundingClientRect();
  return box.bottom <= bounds.top || box.top >= bounds.bottom ? undefined : button;
}

/** A file block's element in the Explanation (SlideView's `.review-file-group`), once its section's code has rendered. */
export function findBlockElement(root: ParentNode, block: { filePath: string; run: number }) {
  return [...root.querySelectorAll<HTMLElement>('.review-file-group[data-file-path]')].find(
    (element) => element.dataset.filePath === block.filePath && element.dataset.fileRun === String(block.run)
  );
}
