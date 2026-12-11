import { readVerification, type ResearchSummary } from './explanation-verification';

/**
 * The "Can't tell" lines: what an explanation could not determine, said plainly. Code builds them from facts the
 * explanation already saved, with fixed sentences and saved text; no model writes them.
 * - Research's open questions (`ReviewGuide.openPoints`): explanation level.
 * - Research that was meant to run and did not finish (the verification note's `researchRun`): explanation level.
 * - Claims the grounding check removed (lib/explanation-grounding-pass.ts): each section that lost some
 *   (`Slide.groundingRemoved`), and one explanation-level line naming them.
 * - Claims removed from the overview (`ReviewGuide.overviewGroundingRemoved`): only where the overview's text shows.
 * A section shows its own items at the end of its text. The explanation-level ones show in the Brief after What it
 * means; without a Brief, in the Change overview, or after the text of a single section.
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

/**
 * Where section 0 shows the explanation-level items: the Brief (the overview's text is hidden), the Change overview, or
 * after the text of a single section, which has no overview; `single-summary` when the overview's summary shows under
 * that section (lib/explanation-shape.ts `singleSectionSummary`).
 */
export type CantTellTop = 'brief' | 'overview' | 'single' | 'single-summary';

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
  /** What the grounding check removed from the overview. Absent in explanations saved before it was counted. */
  overviewGroundingRemoved?: unknown;
  slides: readonly { title: string; groundingRemoved?: unknown; draftStatus?: unknown }[];
}

const OUTSIDE = "effects outside the diff weren't checked";
const REMOVED = "were removed because the code didn't support them.";
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The research item, from what research did: none when it ran to the end. Only research that was meant to run and did
 * not finish gives one: a timeout, a failure, or no provider. Research skipped by design gives none, and the verification
 * note says why: `no-questions` (nothing to check), `tiny` and `docs-only` (the PR-size rule), `single-pass` (the
 * setting needs parallel sections) and `local` (no PR commits).
 */
function researchItem(run: ResearchSummary): CantTellItem | undefined {
  const item = (text: string): CantTellItem => ({ text, source: 'research' });
  if (run.skipped && !run.topics) {
    if (run.skipped === 'timeout') return item(`Research ran out of time, so ${OUTSIDE}.`);
    if (run.skipped === 'failed' || run.skipped === 'unavailable') return item(`Research didn't run, so ${OUTSIDE}.`);
    return undefined;
  }
  const parts = [
    run.skipped === 'timeout' &&
      (run.planned > run.topics
        ? `stopped at its time limit after ${run.topics} of ${plural(run.planned, 'topic')}`
        : 'stopped at its time limit'),
    !!run.failed && `failed for ${plural(run.failed, 'topic')}`,
  ].filter(Boolean);
  return parts.length ? item(`Research ${parts.join(' and ')}, so some ${OUTSIDE}.`) : undefined;
}

/** A saved removal count: a positive whole number, or none. */
const removedCount = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0);

/** Markdown as pieces: a code span or a link is one piece, never cut; any other character is a piece of its own. */
function markdownPieces(text: string): { text: string; atomic: boolean }[] {
  const pieces: { text: string; atomic: boolean }[] = [];
  let at = 0;
  for (const match of text.matchAll(/(`+)[^`]*?\1|!?\[[^\]]*\]\([^)]*\)/g)) {
    for (const char of text.slice(at, match.index)) pieces.push({ text: char, atomic: false });
    pieces.push({ text: match[0], atomic: true });
    at = match.index + match[0].length;
  }
  for (const char of text.slice(at)) pieces.push({ text: char, atomic: false });
  return pieces;
}

/** Closing emphasis or a closing quote, which may follow a question's mark before the space that ends it. */
const CLOSERS = new Set(['*', '_', '"', "'", '”', '’']);

/** The pieces up to the first emphasis run still open at their end (`*`, `**`, `_`…), so a cut never leaves one open. */
function withoutOpenEmphasis(pieces: readonly { text: string; atomic: boolean }[]) {
  const open: { run: string; index: number }[] = [];
  const word = (index: number) => /[\p{L}\p{N}]/u.test(pieces[index]?.text ?? '');
  for (let i = 0; i < pieces.length; ) {
    const mark = pieces[i].text;
    if (pieces[i].atomic || (mark !== '*' && mark !== '_')) {
      i++;
      continue;
    }
    let j = i;
    while (j < pieces.length && !pieces[j].atomic && pieces[j].text === mark) j++;
    const run = mark.repeat(j - i);
    // An underscore inside a word (snake_case) is not emphasis.
    if (!(mark === '_' && word(i - 1) && word(j))) {
      if (open.at(-1)?.run === run) open.pop();
      else open.push({ run, index: i });
    }
    i = j;
  }
  return open.length ? pieces.slice(0, open[0].index) : pieces;
}

/**
 * An open question as one item: up to its first question mark outside code and links (with any closing emphasis or
 * quote after it), or the whole point when it has none there. Past the length limit it is cut with an ellipsis, never
 * inside a code span or a link (one that does not fit is left out), and never leaving emphasis open. The open points
 * list keeps the text whole.
 */
export function shortQuestion(point: string): string {
  const pieces = markdownPieces(point.replace(/\s+/g, ' ').trim());
  let end = -1;
  for (let i = 0; i < pieces.length && end < 0; i++) {
    if (pieces[i].atomic || pieces[i].text !== '?') continue;
    let j = i + 1;
    while (j < pieces.length && !pieces[j].atomic && CLOSERS.has(pieces[j].text)) j++;
    if ((pieces[j]?.text ?? ' ') === ' ') end = j;
  }
  const kept = end >= 0 ? pieces.slice(0, end) : pieces;
  const whole = kept.map((piece) => piece.text).join('');
  if (whole.length <= MAX_QUESTION_LENGTH) return whole;
  const cut: { text: string; atomic: boolean }[] = [];
  let length = 0;
  for (const piece of kept) {
    if (length + piece.text.length > MAX_QUESTION_LENGTH - 1) break;
    cut.push(piece);
    length += piece.text.length;
  }
  return `${withoutOpenEmphasis(cut).map((piece) => piece.text).join('').trimEnd()}…`;
}

/** A section title inside a sentence: one line, in quotes, its Markdown characters escaped so it reads as written. */
const quoted = (title: string) => `“${title.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]()<>#|~!]/g, '\\$&')}”`;

function namedSections(titles: readonly string[]): string {
  const named = titles.slice(0, NAMED_SECTIONS).map(quoted);
  const rest = titles.length - named.length;
  if (rest > 0) return `${named.join(', ')} and ${plural(rest, 'other section')}`;
  return named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0];
}

/**
 * Every "Can't tell" item the saved facts give, before deduplication and caps. `top` is where the explanation-level
 * ones show: after a single section the line naming sections is left out (the section's own line says it), and the
 * overview's removals are listed only where the overview's text shows. Pure.
 */
export function cantTellItems(input: CantTellInput, top: CantTellTop = 'brief'): CantTellItem[] {
  const items: CantTellItem[] = [];
  const verification = readVerification(input.verification);
  const run = verification?.research ? verification.researchRun : undefined;
  const research = run && researchItem(run);
  if (research) items.push(research);
  const removedIn = input.slides.flatMap((slide, index) =>
    !slide.draftStatus && removedCount(slide.groundingRemoved) ? [{ index, title: slide.title }] : []
  );
  const counted = typeof input.overviewGroundingRemoved === 'number';
  const single = top === 'single' || top === 'single-summary';
  if (removedIn.length && !single)
    items.push({
      text: `Some claims about ${namedSections(removedIn.map((slide) => slide.title))} ${REMOVED}`,
      source: 'grounding',
    });
  if (counted && removedCount(input.overviewGroundingRemoved) && (top === 'overview' || top === 'single-summary'))
    items.push({ text: `Some claims in the overview ${REMOVED}`, source: 'grounding' });
  // An explanation saved before the counts were kept: one line without places. Not in the Brief, which hides the
  // overview, where the removals may have been.
  if (!counted && !removedIn.length && top !== 'brief' && verification && verification.grounding.removed > 0)
    items.push({ text: `Some claims ${REMOVED}`, source: 'grounding' });
  for (const point of input.openPoints ?? []) {
    if (typeof point !== 'string' || !point.trim()) continue;
    items.push({ text: `Research left this open: ${shortQuestion(point)}`, source: 'open-question' });
  }
  for (const { index } of removedIn)
    items.push({ text: `Some claims in this section ${REMOVED}`, source: 'grounding', section: index + 1 });
  return items;
}

/** Two items that say the same thing: the same text, whatever the case, spacing and trailing punctuation. */
const sameKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.!?…:;,]+$/u, '');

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

/**
 * The explanation's "Can't tell" lines: its own items, then `extra` from other sources, grouped and capped. `top` is
 * where section 0 shows the explanation-level ones.
 */
export function explanationCantTell(
  input: CantTellInput,
  extra: readonly CantTellItem[] = [],
  top: CantTellTop = 'brief'
): CantTell {
  return groupCantTell([...cantTellItems(input, top), ...extra], input.slides.length);
}

/**
 * Where section 0 shows the explanation-level items, from whether there is a Brief, how many sections, and whether a
 * single section shows the overview's summary under it.
 */
export const cantTellTop = (hasBrief: boolean, sections: number, singleSummary = false): CantTellTop =>
  sections === 1 ? (singleSummary ? 'single-summary' : 'single') : hasBrief ? 'brief' : 'overview';
