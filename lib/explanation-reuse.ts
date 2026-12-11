import { buildGroundingMaterial, checkGrounding, type GroundingSources } from './explanation-grounding';
import { FENCE_OPEN, fenceClosing, formatExcerptReference, parseExcerptReference } from './explanation-excerpts';
import { parseDiffLines, type DiffLineInfo } from './diff-lines';
import { unitId } from './viewed-parts';
import { OTHER_CHANGES_ID, sectionStableId } from './section-ids';
import type { DiffHunk, Slide } from './types';
import { rekeyHunkTags } from './hunk-tags';

/**
 * Section reuse after a PR push (docs: section reuse after a push, design §2, §3 and §5). After a push, only the
 * sections whose code changed are written again: text stays stable, and cost and time go down. Pure: the main process
 * (src/main.ts) and the comprehension eval's update mode (scripts/comprehension-eval/pipeline.ts) share it.
 *
 * The rule fails closed. A section is kept only when each of its hunks is still one current hunk with the same path and
 * the same lines (added, removed and context, exactly); the `@@` line numbers may differ, and a kept section takes the
 * current numbers. "Other changes", drafts, sections without code and sections with slices, line ranges or moves are
 * always written again. A kept section is then checked again with the grounding check against the current code (no
 * model call): a section that names code that is gone is written again. Cross-file meaning changes are not detected.
 */

/** Below this share of the earlier sections kept, the update writes every section: too little would carry over. */
export const REUSE_MIN_SHARE = 0.3;
/**
 * Automatic updates wait until a PR's head has been still this long: several pushes in a row give one update, of the
 * latest head.
 */
export const AUTO_UPDATE_QUIET_MS = 10 * 60_000;

/** What an updated explanation saves about the update (`ReviewGuide.reuse`). */
export interface ReuseInfo {
  /** The explanation it updated. */
  from: string;
  /** That explanation's revision (its viewed-parts key, lib/use-viewed-parts.ts). */
  fromRevision?: string;
  kept: number;
  written: number;
  /** Viewed-part unit ids of the kept hunks, [old, new]: the parts seen that carry to this version. */
  units?: [string, string][];
}

/** A hunk of the current revision, as generation indexes it: its id and the lines a section shows. */
export interface CurrentHunk {
  id: string;
  filePath: string;
  hunkHeader: string;
  content: string;
}

/** A hunk's key for matching across pushes: its path, its header's text after the numbers, and its lines. */
export function hunkBodyKey(hunk: Pick<DiffHunk, 'filePath' | 'hunkHeader' | 'content'>): string {
  const suffix = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@(.*)$/.exec(hunk.hunkHeader.split('\n')[0])?.[1];
  return JSON.stringify([hunk.filePath, suffix ?? hunk.hunkHeader, hunk.content]);
}

/** Line numbers of one kept hunk, old to new, on each side. */
interface LineMap {
  filePath: string;
  head: Map<number, number>;
  base: Map<number, number>;
  /** Each old row's `lineNumber` (what a review check names) to the same row's new one, one entry per row. */
  rows: Map<number, number[]>;
}

function lineMap(old: Pick<DiffHunk, 'filePath' | 'hunkHeader' | 'content'>, now: CurrentHunk): LineMap | undefined {
  const before = parseDiffLines(old.hunkHeader, old.content);
  const after = parseDiffLines(now.hunkHeader, now.content);
  if (before.length !== after.length) return undefined;
  const map: LineMap = { filePath: old.filePath, head: new Map(), base: new Map(), rows: new Map() };
  const add = (into: Map<number, number>, from: number | null, to: number | null) => {
    if (from != null && to != null && !into.has(from)) into.set(from, to);
  };
  before.forEach((line: DiffLineInfo, index) => {
    const next = after[index];
    add(map.head, line.headLineNumber, next.headLineNumber);
    add(map.base, line.baseLineNumber, next.baseLineNumber);
    map.rows.set(line.lineNumber, [...(map.rows.get(line.lineNumber) ?? []), next.lineNumber]);
  });
  return map;
}

const lookup = (maps: readonly LineMap[], filePath: string, side: 'head' | 'base', line: number) => {
  for (const map of maps) if (map.filePath === filePath && map[side].has(line)) return map[side].get(line);
  return undefined;
};

/**
 * Excerpt fences in text with their line numbers moved (lib/explanation-excerpts.ts). Undefined when a fence names a
 * line no kept hunk shows: the section is written again rather than show other lines.
 */
export function remapExcerpts(text: string, maps: readonly LineMap[]): string | undefined {
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const open = FENCE_OPEN.exec(lines[index]);
    if (!open) continue;
    const close = fenceClosing(open[2]);
    let end = index + 1;
    while (end < lines.length && !close.test(lines[end])) end++;
    if (open[3] === 'excerpt')
      for (let at = index + 1; at < end; at++) {
        const body = lines[at].slice(open[1].length);
        if (!body.trim()) continue;
        const ref = parseExcerptReference(body);
        if (!ref) return undefined;
        const side = ref.side === 'after' ? 'head' : 'base';
        const start = lookup(maps, ref.filePath, side, ref.start);
        const stop = lookup(maps, ref.filePath, side, ref.end);
        if (start === undefined || stop === undefined) return undefined;
        lines[at] = open[1] + formatExcerptReference({ ...ref, start, end: stop });
      }
    index = end;
  }
  return lines.join('\n');
}

/** Every `{ filePath, startLine, endLine? }` in a section's diagrams moved to the new head-side numbers. */
function remapEvidence<T>(value: T, maps: readonly LineMap[]): T {
  if (Array.isArray(value)) return value.map((item: unknown) => remapEvidence(item, maps)) as T;
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) out[key] = remapEvidence(item, maps);
  if (typeof record.filePath === 'string')
    for (const key of ['startLine', 'endLine', 'line'] as const) {
      const line = record[key];
      if (typeof line !== 'number') continue;
      const moved = lookup(maps, record.filePath, 'head', line);
      if (moved !== undefined) out[key] = moved;
    }
  return out as T;
}

/**
 * "section 3", "Section 3" and "§ 3" in a section's text: a reference to another section of this explanation by its
 * number, as writers are told to make them ("shown in section 3"). Not one to another document: a number with a
 * sub-number ("section 2.1"), one followed by "of" ("section 4 of the spec"), or one after RFC, ISO, a spec, a chapter
 * and the like ("RFC 9110 section 9") is left alone.
 */
const SECTION_REF = /\b([Ss]ection )(\d{1,3})\b(?![.,]\d)|(§ ?)(\d{1,3})\b(?![.,]\d)/g;
const EXTERNAL_BEFORE = /\b(?:RFC|ISO|IEC|IEEE|ECMA|PEP|W3C|spec|specs|specification|standard|chapter|clause|article|appendix|paragraph|part|manual|docs?|documentation|guide|paper|book|README)\b[^.;:\n]{0,24}$/i;
const EXTERNAL_AFTER = /^\s+(?:of|in)\b/i;

function ownRefs(text: string): { index: number; length: number; prefix: string; number: number }[] {
  return [...text.matchAll(SECTION_REF)].flatMap((match) => {
    const index = match.index ?? 0;
    const end = index + match[0].length;
    if (EXTERNAL_BEFORE.test(text.slice(Math.max(0, index - 40), index)) || EXTERNAL_AFTER.test(text.slice(end, end + 6)))
      return [];
    return [{ index, length: match[0].length, prefix: match[1] ?? match[3], number: Number(match[2] ?? match[4]) }];
  });
}

/** The numbers of this explanation's sections a text refers to. */
export function sectionRefs(text: string): number[] {
  return ownRefs(text).map((ref) => ref.number);
}

/** A text with its references to this explanation's sections moved (`numbers`, old to new); others stay. */
export function renumberSectionRefs(text: string, numbers: ReadonlyMap<number, number>): string {
  let out = text;
  for (const ref of ownRefs(text).reverse()) {
    const next = numbers.get(ref.number);
    if (next !== undefined) out = out.slice(0, ref.index) + `${ref.prefix}${next}` + out.slice(ref.index + ref.length);
  }
  return out;
}

const sectionText = (slide: Pick<Slide, 'narrative' | 'details' | 'reviewFocus' | 'reviewChecks'>) =>
  [slide.narrative, slide.details ?? '', slide.reviewFocus ?? '', ...(slide.reviewChecks ?? []).map((check) => check.text)].join('\n');

/** Every place a section's prose can name another section, renumbered. Titles are left as they are. */
function renumberSlide(slide: Slide, numbers: ReadonlyMap<number, number>): Slide {
  const copy: Slide = { ...slide, narrative: renumberSectionRefs(slide.narrative, numbers) };
  if (slide.details !== undefined) copy.details = renumberSectionRefs(slide.details, numbers);
  if (slide.reviewFocus) copy.reviewFocus = renumberSectionRefs(slide.reviewFocus, numbers);
  if (Array.isArray(slide.reviewChecks)) copy.reviewChecks = slide.reviewChecks.map((check) => ({ ...check, text: renumberSectionRefs(check.text, numbers) }));
  return copy;
}

/**
 * Kept sections whose text names only sections that are kept too (or itself). One that names a section written again
 * is written again: after the push that number may be another section. Repeated until nothing more drops.
 */
export function withoutDanglingRefs(kept: readonly KeptSection[]): KeptSection[] {
  let out = [...kept];
  for (;;) {
    const numbers = new Set(out.map((section) => section.previous.slideNumber));
    const next = out.filter((section) => sectionRefs(sectionText(section.previous)).every((n) => numbers.has(n)));
    if (next.length === out.length) return out;
    out = next;
  }
}

/** A kept section: as it is saved now, the section it was, and the current hunks it shows. */
export interface KeptSection {
  slide: Slide;
  previous: Slide;
  hunkIds: string[];
}

/** Why an earlier section can't be kept as it is, or undefined when it might be (its hunks still to match). */
export function neverKept(slide: Slide): string | undefined {
  if (slide.id === OTHER_CHANGES_ID) return 'other changes';
  if (slide.draftStatus) return 'draft';
  if (!slide.diffHunks.length) return 'no code';
  if (slide.diffHunks.some((hunk) => hunk.sliceId || hunk.lineRanges || hunk.movedFrom)) return 'slices';
  return undefined;
}

/**
 * The earlier explanation's sections that stay as they are after a push, with the current hunks they show. A hunk
 * matches by path and lines (`hunkBodyKey`); a key that two current hunks or two earlier hunks share is ambiguous and
 * matches nothing. A kept section takes the current headers, and every line number it names (excerpts, review checks,
 * diagram evidence) moves with them; one whose excerpt can't be moved is written again. It loses `shownIn`, which named
 * sections of the old numbering, and keeps its stable id.
 */
export function matchPushSections(slides: readonly Slide[], hunks: readonly CurrentHunk[]): { kept: KeptSection[]; hunkIds: Set<string> } {
  const current = new Map<string, CurrentHunk | null>();
  for (const hunk of hunks) {
    const key = hunkBodyKey(hunk);
    current.set(key, current.has(key) ? null : hunk);
  }
  const earlier = new Map<string, number>();
  for (const slide of slides) for (const hunk of slide.diffHunks) earlier.set(hunkBodyKey(hunk), (earlier.get(hunkBodyKey(hunk)) ?? 0) + 1);
  const kept: KeptSection[] = [];
  const hunkIds = new Set<string>();
  for (const slide of slides) {
    if (neverKept(slide)) continue;
    const pairs = slide.diffHunks.map((hunk) => {
      const key = hunkBodyKey(hunk);
      const now = earlier.get(key) === 1 ? current.get(key) : undefined;
      return now && !hunkIds.has(now.id) ? { old: hunk, now } : undefined;
    });
    if (pairs.some((pair) => !pair)) continue;
    const matched = pairs as { old: DiffHunk; now: CurrentHunk }[];
    if (new Set(matched.map((pair) => pair.now.id)).size !== matched.length) continue;
    const maps = matched.map((pair) => lineMap(pair.old, pair.now));
    if (maps.some((map) => !map)) continue;
    const moved = maps as LineMap[];
    const narrative = remapExcerpts(slide.narrative, moved);
    const details = slide.details === undefined ? undefined : remapExcerpts(slide.details, moved);
    if (narrative === undefined || (slide.details !== undefined && details === undefined)) continue;
    const diffHunks = matched.map(({ old, now }) => ({ ...old, hunkHeader: now.hunkHeader, content: now.content, renderedHtml: '' }));
    const copy: Slide = {
      ...slide,
      stableId: sectionStableId(slide),
      narrative,
      ...(details !== undefined ? { details } : {}),
      diffHunks,
    };
    delete copy.shownIn;
    // Code-class tags are keyed by each entry's header, which moved with the push: they follow their entries.
    const hunkTags = rekeyHunkTags(slide.hunkTags, matched.map(({ old }, i) => [old, diffHunks[i]]));
    if (hunkTags) copy.hunkTags = hunkTags;
    else delete copy.hunkTags;
    // A review check names a row of its hunk by its number (main's "Sanitize reviewChecks"), with no side: the row is
    // the one in the old hunk with that number, and it moves to the same row of the new hunk. When no row or more
    // than one has the number (a removed line and an added one can share it), the check keeps its text only.
    if (Array.isArray(slide.reviewChecks))
      copy.reviewChecks = slide.reviewChecks.map((check) => {
        if (!check.filePath || typeof check.startLine !== 'number') return check;
        const rows = moved.flatMap((map) => (map.filePath === check.filePath ? (map.rows.get(check.startLine as number) ?? []) : []));
        return rows.length === 1 ? { ...check, startLine: rows[0] } : { text: check.text };
      });
    // Diagram evidence names new-side lines (lib/diagram-evidence.ts).
    for (const key of ['diagrams', 'svgIllustration', 'mechanism', 'd2Diagram', 'diagramPlan'] as const)
      if (copy[key] !== undefined) Object.assign(copy, { [key]: remapEvidence(copy[key], moved) });
    // A line note names its side: a LEFT note is a base line, found and moved on the base side. A note on a line no
    // kept hunk shows can't be placed: it goes, as it has no text without its line.
    if (Array.isArray(slide.inlineExplanations))
      copy.inlineExplanations = slide.inlineExplanations.flatMap((note) => {
        const line = lookup(moved, note.filePath, note.side === 'LEFT' ? 'base' : 'head', note.line);
        return line === undefined ? [] : [{ ...note, line }];
      });
    for (const { now } of matched) hunkIds.add(now.id);
    kept.push({ slide: copy, previous: slide, hunkIds: matched.map((pair) => pair.now.id) });
  }
  return { kept, hunkIds };
}

/**
 * Viewed-part ids (lib/viewed-parts.ts `unitId`) of every kept hunk, old to new: a part the reader saw stays seen under
 * the new head. Only these carry: a hunk not kept may read differently under the same id.
 */
export function keptUnits(kept: readonly KeptSection[]): [string, string][] {
  return kept.flatMap(({ slide, previous }) =>
    previous.diffHunks.map((hunk, index): [string, string] => [unitId(hunk), unitId(slide.diffHunks[index])])
  );
}

/**
 * The names a kept section's text puts in code that the current code no longer has (lib/explanation-grounding.ts), the
 * deterministic check alone: no model call. Finding references are left to the findings the section carries. Empty
 * when the section still grounds.
 */
export function staleNames(slide: { title?: string; narrative: string; details?: string }, sources: GroundingSources): string[] {
  return staleNameCheck(sources)(slide);
}

/** `staleNames` for many sections against the same code: the material is built once. */
export function staleNameCheck(sources: GroundingSources): (slide: { title?: string; narrative: string; details?: string }) => string[] {
  const material = buildGroundingMaterial(sources);
  return (slide) => {
    const text = [slide.title ? `# ${slide.title}` : '', slide.narrative, slide.details ?? ''].join('\n\n');
    return [...new Set(checkGrounding(text, material).filter((item) => item.kind !== 'finding').map((item) => item.text))];
  };
}

/** The settings an explanation is written with that decide whether its sections can carry over. */
export interface ReuseSettings {
  provider?: string;
  model?: string;
  effort?: string;
  style?: string;
  customInstructions?: string;
  /** The Shape option: absent is Detect. */
  shape?: string;
  /** Whether a Brief was wanted. */
  brief: boolean;
  reduceNoise?: string;
  focusedSections?: boolean;
  diagrams?: string;
}

const SETTING_NAMES: [keyof ReuseSettings, string][] = [
  ['provider', 'the provider changed'],
  ['model', 'the model changed'],
  ['effort', 'the effort changed'],
  ['style', 'the style changed'],
  ['customInstructions', 'the custom instructions changed'],
  ['shape', 'the shape changed'],
  ['brief', 'the Brief setting changed'],
  ['reduceNoise', 'Reduce noise changed'],
  ['focusedSections', 'Focused sections changed'],
  ['diagrams', 'the diagrams setting changed'],
];

/**
 * Why an update after a push writes every section, or undefined when it may keep some (design §3): the reader asked
 * for Regenerate, a setting the sections were written with differs, or the base branch changed. An explanation that
 * saved no base branch compares its base commit instead (fail closed: another commit is another base).
 */
export function reuseBlocker(input: {
  regenerate?: boolean;
  previous: ReuseSettings;
  current: ReuseSettings;
  previousBase: { branch?: string; sha?: string };
  currentBase: { branch: string; sha?: string };
}): string | undefined {
  if (input.regenerate) return 'you chose Regenerate';
  for (const [key, reason] of SETTING_NAMES) if ((input.previous[key] ?? '') !== (input.current[key] ?? '')) return reason;
  const { previousBase, currentBase } = input;
  if (previousBase.branch ? previousBase.branch !== currentBase.branch : previousBase.sha !== currentBase.sha)
    return 'the base branch changed';
  return undefined;
}

/**
 * What "Other changes" says: plainly, that no section explains its hunks. After an update, a changed hunk that no kept
 * section and no section written again shows goes there, never nowhere (fail closed).
 */
export const NOT_COVERED_NARRATIVE = 'Not covered by the sections above: no section explains these changes.';

/**
 * Every hunk with a place in an explanation: cut as noise on purpose, shown by a section written now, or, after a push,
 * shown by a kept section. Any other changed hunk is not covered (`notCoveredHunks`).
 */
export function placedHunkIds(input: { cut: Iterable<string>; written: Iterable<string>; kept?: Iterable<string> }): Set<string> {
  return new Set([...input.cut, ...input.written, ...(input.kept ?? [])]);
}

/**
 * The changed hunks with no place: not shown by a section (kept or written) and not cut as noise. `placed` holds the
 * ids of both. They go to "Other changes".
 */
export function notCoveredHunks<T extends { id: string }>(hunks: readonly T[], placed: ReadonlySet<string>): T[] {
  return hunks.filter((hunk) => !placed.has(hunk.id));
}

/** The earlier sections that count for the share kept: every one but "Other changes" and drafts. */
export const countedSections = (slides: readonly Slide[]) =>
  slides.filter((slide) => slide.id !== OTHER_CHANGES_ID && !slide.draftStatus).length;

/** Whether too few sections survive to keep any (`REUSE_MIN_SHARE`). */
export const tooFewKept = (kept: number, total: number) => total === 0 || kept / total < REUSE_MIN_SHARE;

/** Activity's line for an update: what it kept and wrote, or why it wrote every section. */
export function reuseActivityLine(outcome: { kept: number; total: number; written?: number } | { reason: string }): string {
  if ('reason' in outcome) return `Wrote all sections: ${outcome.reason}`;
  const kept = `Kept ${outcome.kept} of ${outcome.total} section${outcome.total === 1 ? '' : 's'}`;
  return outcome.written === undefined ? kept : `${kept} · rewrote ${outcome.written}`;
}

// ── The planner with kept sections fixed (design §5) ────────────────────────────────────────────────────────────────

/** A kept section's one-line gist for the planner: its narrative's first sentence, without Markdown, capped. */
export function sectionGist(slide: Pick<Slide, 'narrative'>, limit = 160): string {
  const prose = slide.narrative
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[\[[a-z0-9-]+\|([^\]]*)\]\]/g, '$1')
    .replace(/\[\[([a-z0-9-]+)\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const first = /^.*?[.!?](?=\s|$)/.exec(prose)?.[0] ?? prose;
  return first.length > limit ? `${first.slice(0, limit - 1).trimEnd()}…` : first;
}

/** A kept section's label in the planner's block: K1, K2… in their order. */
export const keptLabel = (index: number) => `K${index + 1}`;

/**
 * The planner's note about the sections an update keeps: fixed, in their order, with a title and a gist each. The
 * planner plans only the hunks listed, and places each new topic after a kept section or at the end.
 */
export function keptSectionsBlock(kept: readonly Pick<Slide, 'title' | 'narrative'>[]): string {
  const rows = kept.map((slide, index) => `${keptLabel(index)}. ${slide.title.replace(/\s+/g, ' ').trim()} — ${sectionGist(slide)}`);
  return `<kept_sections>
This is an update after a push. These sections of the explanation stay exactly as they are, in this order. They already explain hunks that are not listed here. Do not plan, edit, merge, reorder or drop them, and do not plan topics for their code.
${rows.join('\n')}
</kept_sections>
Plan topics only for the hunks listed. Give every topic an "after" field: the label of the kept section it reads best after ("K1" to "${keptLabel(kept.length - 1)}"), or "end" to place it after all of them.`;
}

/** The schema line the planner's topics get with kept sections. */
export const KEPT_AFTER_FIELD = '      "after": "K1" | "end",';

/** A topic's place among the kept sections: the 1-based kept section it follows, or 'end'. Anything else is 'end'. */
export function plannedPlacement(after: unknown, keptCount: number): number | 'end' {
  if (typeof after !== 'string') return 'end';
  const match = /^\s*K(\d+)\s*$/i.exec(after);
  const number = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(number) && number >= 1 && number <= keptCount ? number : 'end';
}

/**
 * The final order (design §5): kept sections in their earlier order, each new section right after the kept section it
 * was placed after, in the planner's order, and the rest at the end. Returns the positions (indexes into `kept`, then
 * `written` offset by `kept.length`) in reading order.
 */
export function arrangeSections(keptCount: number, placements: readonly (number | 'end')[]): number[] {
  const after = new Map<number | 'end', number[]>();
  placements.forEach((place, index) => {
    const key = place === 'end' || place < 1 || place > keptCount ? 'end' : place;
    after.set(key, [...(after.get(key) ?? []), keptCount + index]);
  });
  const order: number[] = [];
  for (let index = 0; index < keptCount; index++) order.push(index, ...(after.get(index + 1) ?? []));
  order.push(...(after.get('end') ?? []));
  return order;
}

/**
 * Sections in their final order, numbered again from 1 (`slide-N`). Written sections were numbered after the kept ones
 * while they were written (`keptCount + i + 1`): their `shownIn` and the section numbers their text names ("shown in
 * section 4") move to the new numbers. Kept sections have no `shownIn`; the numbers their text names are the earlier
 * explanation's, and move the same way. Kept sections must still have their earlier `slideNumber`. Returns each section's new id by the section it was, for what was keyed by the ids the
 * sections had while written (terms, diagram places, writer sources).
 */
export function placeSections(
  kept: readonly Slide[],
  written: readonly Slide[],
  placements: readonly (number | 'end')[]
): { slides: Slide[]; ids: Map<Slide, string> } {
  const all = [...kept, ...written];
  const order = arrangeSections(kept.length, placements);
  // Provisional number (position + 1, kept first) to final number: what written sections' text and shownIn name.
  const numberOf = new Map(order.map((position, index) => [position + 1, index + 1]));
  // A kept section's text names sections by their numbers in the earlier explanation (all kept: withoutDanglingRefs).
  const keptNumberOf = new Map(order.flatMap((position, index) => (position < kept.length ? [[kept[position].slideNumber, index + 1] as const] : [])));
  const ids = new Map<Slide, string>();
  const slides = order.map((position, index) => {
    const slide = all[position];
    const id = `slide-${index + 1}`;
    ids.set(slide, id);
    const copy: Slide = { ...renumberSlide(slide, position < kept.length ? keptNumberOf : numberOf), id, slideNumber: index + 1 };
    const shownIn = position >= kept.length ? slide.shownIn?.map((number) => numberOf.get(number) ?? number).sort((a, b) => a - b) : undefined;
    if (shownIn?.length) copy.shownIn = shownIn;
    else delete copy.shownIn;
    return copy;
  });
  return { slides, ids };
}

// ── Debounced automatic updates (design §3) ──────────────────────────────────────────────────────────────────────────

/** When the poller first saw each PR's current head (src/main.ts, Phase 3): in memory, read only by the poll. */
export interface HeadSeen {
  headSha: string;
  seenAt: number;
}

/**
 * Whether the poller starts the automatic update of a PR whose head moved: only once the head has been still for
 * `AUTO_UPDATE_QUIET_MS`, so several pushes in a row give one update, of the latest head. The push is no later than
 * the poll that first saw the head, nor than the PR's `updatedAt`; the earlier of the two counts. Records the head in
 * `seen`, and forgets it once due. It needs no timer: the next poll asks again.
 */
export function autoUpdateDue(
  seen: Map<string, HeadSeen>,
  pr: { url: string; headSha: string; updatedAt?: string },
  now: number,
  quietMs = AUTO_UPDATE_QUIET_MS
): boolean {
  const known = seen.get(pr.url);
  const seenAt = known?.headSha === pr.headSha ? known.seenAt : now;
  const updated = pr.updatedAt ? Date.parse(pr.updatedAt) : NaN;
  const pushedBy = Number.isFinite(updated) ? Math.min(seenAt, updated) : seenAt;
  if (now - pushedBy >= quietMs) {
    seen.delete(pr.url);
    return true;
  }
  seen.set(pr.url, { headSha: pr.headSha, seenAt });
  return false;
}

/** Forgets the heads of PRs the poll no longer considers (closed, muted, or explained again elsewhere). */
export function pruneHeads(seen: Map<string, HeadSeen>, candidates: Iterable<string>): void {
  const live = new Set(candidates);
  for (const url of [...seen.keys()]) if (!live.has(url)) seen.delete(url);
}
