import { readVerification, type ResearchSummary } from './explanation-verification';

/**
 * The "Can't tell" lines: what an explanation could not determine, said plainly. Code builds them from facts the
 * explanation already saved, with fixed sentences and saved text; no model writes them.
 * - Research's open questions (`ReviewGuide.openPoints`): explanation level.
 * - Research that was skipped, timed out or failed for some topics (the verification note's `researchRun`): explanation
 *   level.
 * - Claims the grounding check removed (lib/explanation-grounding-pass.ts): each section that lost some
 *   (`Slide.groundingRemoved`), and one explanation-level line naming them.
 * A section shows its own items at the end of its text; the Brief shows the explanation-level ones after What it means.
 * Other sources (such as a per-topic research status) pass their items to `groupCantTell` with the rest.
 */

export type CantTellSource = 'open-question' | 'research' | 'grounding' | (string & {});

export interface CantTellItem {
  /** One plain sentence that names where it comes from. Markdown, as open points are. */
  text: string;
  source: CantTellSource;
  /** The section (1-based) it belongs to; absent for the explanation as a whole. */
  section?: number;
}

export interface CantTell {
  /** The explanation-level items, at most `MAX_EXPLANATION_CANT_TELL`. */
  explanation: CantTellItem[];
  /** Each section's items by its index (0-based), at most `MAX_SECTION_CANT_TELL` each; empty for most. */
  sections: CantTellItem[][];
}

export const MAX_SECTION_CANT_TELL = 3;
export const MAX_EXPLANATION_CANT_TELL = 4;
/** An open question as a "Can't tell" item is cut shorter than in the open points: the full text is listed there. */
const MAX_QUESTION_LENGTH = 240;
/** Section titles the explanation-level grounding line names before it counts the rest. */
const NAMED_SECTIONS = 2;

/** What the builder reads: a saved explanation, or the parts of one. */
export interface CantTellInput {
  openPoints?: readonly unknown[];
  verification?: unknown;
  slides: readonly { title: string; groundingRemoved?: unknown; draftStatus?: unknown }[];
}

const OUTSIDE = "effects outside the diff weren't checked";
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The research item, from what research did: none when it ran to the end. */
function researchItem(run: ResearchSummary): CantTellItem | undefined {
  const item = (text: string): CantTellItem => ({ text, source: 'research' });
  if (run.skipped && !run.topics) {
    if (run.skipped === 'timeout') return item(`Research ran out of time, so ${OUTSIDE}.`);
    if (run.skipped === 'failed' || run.skipped === 'unavailable') return item(`Research didn't run, so ${OUTSIDE}.`);
    return item(`Research was skipped, so ${OUTSIDE}.`);
  }
  if (run.skipped === 'timeout' && run.planned > run.topics)
    return item(
      `Research stopped at its time limit after ${run.topics} of ${plural(run.planned, 'topic')}, so ${OUTSIDE} for the rest.`
    );
  if (run.failed) return item(`Research failed for ${plural(run.failed, 'topic')}, so ${OUTSIDE} there.`);
  return undefined;
}

/** A saved removal count: a positive whole number, or none. */
const removedCount = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0);

/** The first sentence of an open question, cut short; the open points list keeps it whole. */
function shortQuestion(point: string): string {
  const text = point.replace(/\s+/g, ' ').trim();
  const first = /^(.+?[.?!])(?:\s|$)/.exec(text)?.[1] ?? text;
  return first.length > MAX_QUESTION_LENGTH ? `${first.slice(0, MAX_QUESTION_LENGTH - 1).trimEnd()}…` : first;
}

/** A section title inside a sentence: one line, in quotes. */
const quoted = (title: string) => `“${title.replace(/\s+/g, ' ').trim()}”`;

function namedSections(titles: readonly string[]): string {
  const named = titles.slice(0, NAMED_SECTIONS).map(quoted);
  const rest = titles.length - named.length;
  if (rest > 0) return `${named.join(', ')} and ${plural(rest, 'other section')}`;
  return named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0];
}

/** Every "Can't tell" item the saved facts give, before deduplication and caps. Pure. */
export function cantTellItems(input: CantTellInput): CantTellItem[] {
  const items: CantTellItem[] = [];
  const verification = readVerification(input.verification);
  const run = verification?.research ? verification.researchRun : undefined;
  const research = run && researchItem(run);
  if (research) items.push(research);
  const removedIn = input.slides.flatMap((slide, index) =>
    !slide.draftStatus && removedCount(slide.groundingRemoved) ? [{ index, title: slide.title }] : []
  );
  if (removedIn.length)
    items.push({
      text: `Some claims about ${namedSections(removedIn.map((slide) => slide.title))} were removed because the code didn't support them.`,
      source: 'grounding',
    });
  // An explanation saved before per-section counts, or removals only in the overview: one line without places.
  else if (verification && verification.grounding.removed > 0)
    items.push({ text: "Some claims were removed because the code didn't support them.", source: 'grounding' });
  for (const point of input.openPoints ?? []) {
    if (typeof point !== 'string' || !point.trim()) continue;
    items.push({ text: `Research left this open: ${shortQuestion(point)}`, source: 'open-question' });
  }
  for (const { index } of removedIn)
    items.push({
      text: "Some claims in this section were removed because the code didn't support them.",
      source: 'grounding',
      section: index + 1,
    });
  return items;
}

/** Two items that say the same thing: the same words, whatever the case, spacing and punctuation. */
const sameKey = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Items grouped by where they show: deduplicated within each place, in the order given, at most
 * `MAX_EXPLANATION_CANT_TELL` for the explanation and `MAX_SECTION_CANT_TELL` per section. An item for a section the
 * explanation does not have is left out. Pure.
 */
export function groupCantTell(items: readonly CantTellItem[], sectionCount: number): CantTell {
  const explanation: CantTellItem[] = [];
  const sections: CantTellItem[][] = Array.from({ length: Math.max(0, sectionCount) }, () => []);
  const seen = new Map<number, Set<string>>();
  for (const item of items) {
    const text = item.text.trim();
    if (!text) continue;
    const place = item.section ?? 0;
    if (!Number.isInteger(place) || place < 0 || place > sections.length) continue;
    const list = place ? sections[place - 1] : explanation;
    if (list.length >= (place ? MAX_SECTION_CANT_TELL : MAX_EXPLANATION_CANT_TELL)) continue;
    const keys = seen.get(place) ?? new Set<string>();
    seen.set(place, keys);
    const key = sameKey(text);
    if (keys.has(key)) continue;
    keys.add(key);
    list.push({ ...item, text });
  }
  return { explanation, sections };
}

/** The explanation's "Can't tell" lines: its own items, then `extra` from other sources, grouped and capped. */
export function explanationCantTell(input: CantTellInput, extra: readonly CantTellItem[] = []): CantTell {
  return groupCantTell([...cantTellItems(input), ...extra], input.slides.length);
}
