import type { Slide } from './types';

/**
 * Stable section ids (docs: section reuse after a push, design §5). Sections are numbered again in each version, but
 * each keeps an id across versions: a section kept after a push keeps its id, a new or rewritten section gets a fresh
 * one. The reading position, links into an explanation and viewed state resolve through the id, so a kept section is
 * found again after it moves. Pure and renderer-safe.
 *
 * An explanation saved before ids has none: its sections' ids come from their numbers (`n3`), which a kept section of
 * such an explanation then carries into the next version.
 */

/** The id "Other changes" always has: it is written again after every push, but it is the same place. */
export const OTHER_CHANGES_ID = 'other-changes';

type Numbered = Pick<Slide, 'stableId' | 'slideNumber'> & { id?: string };

/** The id a section of an older explanation gets from its number. */
export const legacySectionId = (slideNumber: number) => `n${slideNumber}`;

/** A section's stable id: its own, else "Other changes" by its id, else one from its number. */
export const sectionStableId = (slide: Numbered): string =>
  slide.stableId ?? (slide.id === OTHER_CHANGES_ID ? OTHER_CHANGES_ID : legacySectionId(slide.slideNumber));

/** A fresh id for a new or rewritten section: random, so it never matches one an earlier version gave out. */
export function freshSectionId(random: () => string = () => crypto.randomUUID()): string {
  return `s${random().replace(/-/g, '').slice(0, 10)}`;
}

/**
 * Sections with an id each: one they have, "Other changes" its fixed id, else a fresh one. Ids are unique: a second
 * section with an id already taken gets a fresh one (fail closed: a link never lands on the wrong one of two).
 */
export function withStableIds<T extends Numbered>(slides: readonly T[], fresh: () => string = freshSectionId): T[] {
  const taken = new Set<string>();
  return slides.map((slide) => {
    let id = slide.stableId ?? (slide.id === OTHER_CHANGES_ID ? OTHER_CHANGES_ID : undefined);
    while (!id || taken.has(id)) id = fresh();
    taken.add(id);
    return id === slide.stableId ? slide : { ...slide, stableId: id };
  });
}

/** Where a link to a section lands: its 1-based number in this version, and a notice when it is not the section asked for. */
export interface SectionLanding {
  section: number;
  /** Set when the section linked to was rewritten or removed, so the nearest one is shown. */
  moved?: boolean;
}

/**
 * The section a link to `id` lands on. Found by id, it is exact. Else, with the version the link came from
 * (`previous`), the nearest section of that version that this one still has, searching outward from it, after before;
 * else the number the link named (`fallback`), within range. Undefined when there is nothing to land on.
 */
export function landOnSection(
  slides: readonly Numbered[],
  target: { id?: string; number?: number },
  previous?: readonly Numbered[]
): SectionLanding | undefined {
  if (!slides.length) return undefined;
  const index = new Map(slides.map((slide, at) => [sectionStableId(slide), at + 1]));
  if (target.id && index.has(target.id)) return { section: index.get(target.id) as number };
  if (target.id && previous?.length) {
    const from = previous.findIndex((slide) => sectionStableId(slide) === target.id);
    if (from >= 0)
      for (let distance = 1; distance < previous.length; distance++)
        for (const at of [from + distance, from - distance]) {
          const near = previous[at] && index.get(sectionStableId(previous[at]));
          if (near) return { section: near, moved: true };
        }
  }
  const number = target.number;
  if (number === undefined || !Number.isSafeInteger(number) || number < 1) return undefined;
  const section = Math.min(number, slides.length);
  // A number alone is exact only for a link made without an id, or for this very version.
  return target.id ? { section, moved: true } : { section };
}

/** The notice shown when a link lands on a section other than the one it named. */
export const MOVED_SECTION_NOTICE = 'That section was rewritten or removed in this version. Showing the nearest section.';
