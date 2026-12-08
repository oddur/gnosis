import { rangeBlockHunks, type SliceOwners } from './explanation-ranges';
import { peekHunks } from './review-peek';
import { prepareReviewHunk } from './review-diff';
import type { DiffHunk } from './types';
import { EXCERPT_DATA_LINES, EXCERPT_FOCUS_LINES, judgeExcerpt, type ExcerptRow } from './explanation-excerpt-relevance';

/**
 * Code excerpts in a section's narrative: a fenced block, info string `excerpt`, whose one line names lines of the
 * section's own code:
 *
 *     ```excerpt
 *     src/queue.ts:40-52
 *     ```
 *
 * `path:40-52` and `path:47` are new-side (head) lines. A leading `-`, `path:-30-34` or `path:-30`, means base-side
 * lines, for code the PR deletes. The path is the exact diff path, stack prefix included.
 *
 * Fail closed: an excerpt shows only lines the section's code column shows (its hunks, cut to their ranges with the
 * context Changes shows around them: ExcerptScope). The main process checks new explanations with the default 3
 * context lines; the renderer checks again with the reader's own context lines and the explanation's slice owners, as
 * the code column cuts them, so an excerpt never shows a line the code beside it does not. A range that overlaps those lines is clamped to the one hunk it overlaps most,
 * then capped at EXCERPT_MAX_LINES lines on its side and EXCERPT_MAX_ROWS rows; a range that overlaps none resolves to
 * nothing, and its fence is dropped. The writer's own text inside the fence is never shown as code: only the lines
 * resolved from the PR's diff are. Where text is written (main's passes and drafts: `ExcerptJudging`), a resolved
 * excerpt must also earn its place under its paragraph (lib/explanation-excerpt-relevance.ts): tied to a name the
 * paragraph puts in backticks, short, not a repeat of a hunk, and no block of data. The judged fence is saved; the app
 * and the export only resolve saved fences, never judge again.
 */

export const EXCERPT_MAX_PER_SECTION = 2;
export const EXCERPT_MAX_LINES = 12;
export const EXCERPT_MAX_ROWS = 20;

/**
 * When an excerpt earns its place: the paragraph's claim depends on exact code text the reader cannot confirm from
 * the prose. Baseline point 3 and the shape recipes (lib/explanation-shape.ts) restate it in the same terms.
 */
export const EXCERPT_TEST =
  'show an excerpt only when the claim depends on exact code text that the reader cannot confirm from the prose: a condition or guard, a specific value or constant, a signature, or an order of calls';

export const EXCERPT_DIRECTIVE = `CODE EXCERPTS — narrative
A paragraph may show lines of the section's code right below it, with a fenced block whose info string is excerpt and whose only line is the exact diff path and a line range:
\`\`\`excerpt
src/queue.ts:40-46
\`\`\`
- The test: ${EXCERPT_TEST}. The excerpt shows exactly those lines. Prefer no excerpt over a weak one. Most sections need none.
- Name the condition, value, signature or call in backticks in the paragraph right above the excerpt. The app drops an excerpt whose lines hold nothing that paragraph names in backticks.
- Keep it short: at most ${EXCERPT_FOCUS_LINES} lines. Up to ${EXCERPT_MAX_LINES} lines only for one whole guard, branch, loop, try or function, from its first line to its close. The app trims a longer excerpt to the named lines.
- Never show a block of data or configuration (JSON, YAML, fixtures, tables of entries). When one specific value is the point, show only the 1–${EXCERPT_DATA_LINES} lines that hold it.
- Never repeat a hunk: the reader sees the section's hunks beside the narrative. The app drops an excerpt that covers more than half of a hunk longer than ${EXCERPT_FOCUS_LINES} lines.
- At most ${EXCERPT_MAX_PER_SECTION} excerpts per section, only from THIS section's own hunks. Use new-side numbers (the R: labels). For lines that exist only in removed code, prefix the range with a dash and use L: numbers: src/queue.ts:-30-34. A single line is src/queue.ts:47.
- Do not write code inside the fence. The app shows the PR's actual lines and drops an excerpt it cannot find.
`;

export interface ExcerptReference {
  filePath: string;
  /** after: new-side (head) lines; before: base-side lines, for deleted code. */
  side: 'after' | 'before';
  start: number;
  end: number;
}

/** How the code column cuts the section's hunks (lib/explanation-ranges.ts `rangeBlockHunks`); main uses the defaults. */
export interface ExcerptScope {
  context?: number;
  owners?: SliceOwners;
  section?: number;
}

export interface ResolvedExcerpt extends ExcerptReference {
  /** The lines, cut from the section's hunk, ready for ReviewDiff. */
  hunks: { header: string; content: string }[];
  additions: number;
  deletions: number;
}

/** `path:40-52`, `path:47`, `path:-30-34`, `path:-30`. Undefined for anything else. */
export function parseExcerptReference(text: string): ExcerptReference | undefined {
  const match = /^(.+):(-)?(\d+)(?:-(\d+))?$/.exec(text.trim());
  if (!match) return undefined;
  const filePath = match[1].trim();
  const start = Number(match[3]);
  const end = match[4] ? Number(match[4]) : start;
  if (!filePath || /\s/.test(filePath) || start < 1 || end < start || !Number.isSafeInteger(end)) return undefined;
  return { filePath, side: match[2] ? 'before' : 'after', start, end };
}

export function formatExcerptReference(ref: ExcerptReference): string {
  const range = ref.end > ref.start ? `${ref.start}-${ref.end}` : `${ref.start}`;
  return `${ref.filePath}:${ref.side === 'before' ? '-' : ''}${range}`;
}

/**
 * The excerpt's lines from the section's hunks, or undefined when they are not there. Pure; the same hunks give the
 * same answer in the main process (new explanations) and the renderer (saved ones).
 */
export function resolveExcerpt(
  ref: ExcerptReference,
  sectionHunks: readonly DiffHunk[],
  scope: ExcerptScope = {}
): ResolvedExcerpt | undefined {
  return resolveInHunk(ref, sectionHunks, scope)?.excerpt;
}

/** `resolveExcerpt`, with how many lines on the excerpt's side the hunk it is cut from shows. */
function resolveInHunk(
  ref: ExcerptReference,
  sectionHunks: readonly DiffHunk[],
  scope: ExcerptScope
): { excerpt: ResolvedExcerpt; hunkLines: number; next?: string } | undefined {
  const own = sectionHunks.filter((hunk) => hunk.filePath === ref.filePath);
  if (!own.length) return undefined;
  const lineOf = (line: { baseLineNumber: number | null; headLineNumber: number | null }) =>
    ref.side === 'after' ? line.headLineNumber : line.baseLineNumber;
  let best:
    | { patch: string; lines: NonNullable<ReturnType<typeof prepareReviewHunk>>['lines']; hits: number }
    | undefined;
  for (const hunk of rangeBlockHunks(own, scope).hunks) {
    const prepared = prepareReviewHunk(hunk);
    if (!prepared) continue;
    const hits = prepared.lines.filter((line) => {
      const n = lineOf(line);
      return n != null && n >= ref.start && n <= ref.end;
    }).length;
    if (hits > (best?.hits ?? 0)) best = { patch: prepared.patch, lines: prepared.lines, hits };
  }
  if (!best) return undefined;
  // Clamp to the hunk, then cap: walk from the first line in range, keeping rows until the range ends or a cap is hit.
  const first = best.lines.findIndex((line) => {
    const n = lineOf(line);
    return n != null && n >= ref.start && n <= ref.end;
  });
  let start = 0,
    end = 0,
    sideLines = 0;
  for (let i = first, rows = 0; i < best.lines.length && rows < EXCERPT_MAX_ROWS; i++, rows++) {
    const n = lineOf(best.lines[i]);
    if (n == null) continue;
    if (n > ref.end || sideLines >= EXCERPT_MAX_LINES) break;
    if (!sideLines) start = n;
    end = n;
    sideLines++;
  }
  const hunks = peekHunks(best.patch, { side: ref.side, start, end });
  if (hunks.length !== 1) return undefined;
  // A cut with no old lines that opens its hunk names old line 0, which reads as an added file. Name the old line
  // before it instead, as the hunk's own header does (an insertion at a modified file's top still says 0).
  const header = /^@@ -0,0 \+(\d+),(\d+) @@/.exec(hunks[0].header);
  const hunkOld = /^@@ -(\d+)(?:,(\d+))? /m.exec(best.patch);
  if (header && hunkOld && hunkOld[2] !== '0') {
    const before = Math.max(0, Number(hunkOld[1]) - 1);
    hunks[0] = { ...hunks[0], header: `@@ -${before},0 +${header[1]},${header[2]} @@` };
  }
  const rows = hunks[0].content.split('\n');
  return {
    excerpt: {
      filePath: ref.filePath,
      side: ref.side,
      start,
      end,
      hunks,
      additions: rows.filter((row) => row.startsWith('+')).length,
      deletions: rows.filter((row) => row.startsWith('-')).length,
    },
    hunkLines: best.lines.filter((line) => lineOf(line) != null).length,
    next: best.lines.find((line) => (lineOf(line) ?? 0) > end)?.text,
  };
}

/** The excerpt's rows with the lines on its side that show them: a row of the other side needs the lines around it. */
function excerptRows(excerpt: ResolvedExcerpt): ExcerptRow[] {
  const other = excerpt.side === 'after' ? '-' : '+';
  const rows: ExcerptRow[] = [];
  let next = excerpt.start;
  for (const row of excerpt.hunks[0]?.content.split('\n') ?? []) {
    if (row.startsWith('\\')) continue;
    const own = row[0] !== other;
    const around = [next - 1, next].filter((n) => n >= excerpt.start && n <= excerpt.end);
    rows.push({ lines: own ? [next] : around, text: row.slice(1), own });
    if (own) next++;
  }
  return rows;
}

/** An excerpt fence's reference, resolved and judged against the paragraph above it (lib/explanation-excerpt-relevance.ts). */
function relevantExcerpt(
  body: string,
  paragraph: string,
  sectionHunks: readonly DiffHunk[],
  scope: ExcerptScope
): { excerpt?: ResolvedExcerpt; tied: boolean; trimmed: boolean } {
  const lines = body.split('\n').filter((line) => line.trim());
  const ref = lines.length === 1 ? parseExcerptReference(lines[0]) : undefined;
  const found = ref && resolveInHunk(ref, sectionHunks, scope);
  if (!found) return { tied: false, trimmed: false };
  const { excerpt, hunkLines, next } = found;
  const rows = excerptRows(excerpt);
  const verdict = judgeExcerpt({ filePath: excerpt.filePath, start: excerpt.start, end: excerpt.end, rows, hunkLines, next }, paragraph);
  if (!verdict.keep) return { tied: verdict.tied, trimmed: false };
  if (!verdict.trimmed) return { excerpt, tied: true, trimmed: false };
  const cut = resolveExcerpt({ ...excerpt, start: verdict.start, end: verdict.end }, sectionHunks, scope);
  return { ...(cut ? { excerpt: cut } : {}), tied: true, trimmed: !!cut };
}

/** The excerpt a fence body names, resolved, or undefined. A body must be exactly one reference line. */
export function resolveExcerptFence(
  body: string,
  sectionHunks: readonly DiffHunk[],
  scope: ExcerptScope = {}
): ResolvedExcerpt | undefined {
  const lines = body.split('\n').filter((line) => line.trim());
  if (lines.length !== 1) return undefined;
  const ref = parseExcerptReference(lines[0]);
  return ref && resolveExcerpt(ref, sectionHunks, scope);
}

/**
 * A fence's opening line: any container prefix (blockquote markers, list indentation), the fence, its info word. The
 * prefix lets excerpts in quotes and nested lists count toward the section's limit too.
 */
export const FENCE_OPEN = /^((?:[ \t]*>)*[ \t]*)(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;

/** The line that closes a fence opened with `marker`: the same character, at least as long, after any quote prefix. */
export const fenceClosing = (marker: string) =>
  new RegExp(`^(?:[ \\t]*>)*[ \\t]*${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*$`);

/** What the excerpt check did, counted over the excerpt fences it met (lib/explanation-excerpt-relevance.ts). */
export interface ExcerptStats {
  /** Excerpt fences met. */
  seen: number;
  /** Resolved to the section's lines and tied to their paragraph (rule a), before any trimming. */
  tied: number;
  /** Shown. */
  kept: number;
  /** Shown, cut to fewer lines (rules b and d). */
  trimmed: number;
  /** Removed with their fence: unresolved, untied, a repeat, past the section's limit, or never closed. */
  dropped: number;
}
export const emptyExcerptStats = (): ExcerptStats => ({ seen: 0, tied: 0, kept: 0, trimmed: 0, dropped: 0 });

/**
 * Judge excerpts for relevance as well as resolve them: only where text is written (main's passes, drafts, the eval),
 * never when a saved explanation is shown or exported.
 */
export interface ExcerptJudging {
  /** Counts what the check did. */
  stats?: ExcerptStats;
  /** Each excerpt met: the reference as written, the one kept (undefined when dropped), and whether it was trimmed. */
  record?: (from: string, to: string | undefined, trimmed: boolean) => void;
}

/**
 * A narrative with its excerpts checked against the section's hunks: each that resolves (and, when judging, passes the
 * relevance check against the paragraph above it, lib/explanation-excerpt-relevance.ts) is rewritten to its clamped,
 * maybe trimmed, range; the rest, and any past EXCERPT_MAX_PER_SECTION, are removed with their fence, never their
 * paragraph. An
 * excerpt fence that never closes loses only its opening and reference lines; the text after it stays. Other fences
 * are left alone. The renderer runs this too, on saved narratives, so the limit holds wherever a fence sits.
 */
export function normalizeNarrativeExcerpts(
  narrative: string,
  sectionHunks: readonly DiffHunk[],
  scope: ExcerptScope = {},
  /** How many excerpts this text may keep: a section's details get what its narrative left (`normalizeSectionExcerpts`). */
  limit = EXCERPT_MAX_PER_SECTION,
  /** Judge relevance too: only where text is written. */
  judge?: ExcerptJudging
): string {
  if (!/excerpt/.test(narrative)) return narrative;
  const lines = narrative.split('\n');
  const out: string[] = [];
  const unquote = (line: string) => line.replace(/^(?:[ \t]*>)*/, '');
  const blank = (line: string | undefined) => line !== undefined && !unquote(line).trim();
  let kept = 0;
  let changed = false;
  // The prose paragraph above the next fence: fences between them do not end it, a blank line before new text does.
  let paragraph: string[] = [];
  let ended = true;
  const stats = judge?.stats;
  const count = (key: keyof ExcerptStats) => stats && stats[key]++;
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open) {
      out.push(lines[i]);
      if (blank(lines[i])) ended = true;
      else {
        if (ended) paragraph = [];
        paragraph.push(unquote(lines[i]));
        ended = false;
      }
      continue;
    }
    ended = true;
    const [, prefix, marker, info] = open;
    const closing = fenceClosing(marker);
    let close = i + 1;
    while (close < lines.length && !closing.test(lines[close])) close++;
    if (info !== 'excerpt') {
      out.push(...lines.slice(i, close + 1));
      i = close;
      continue;
    }
    changed = true;
    count('seen');
    if (close >= lines.length) {
      // Never closed: drop the opening and its reference line, keep what follows as text.
      count('dropped');
      judge?.record?.(unquote(lines[i + 1] ?? '').trim(), undefined, false);
      if (i + 1 < lines.length && parseExcerptReference(unquote(lines[i + 1]))) i += 1;
      continue;
    }
    const body = lines.slice(i + 1, close).map(unquote).join('\n');
    const checked = judge
      ? relevantExcerpt(body, paragraph.join('\n'), sectionHunks, scope)
      : { excerpt: resolveExcerptFence(body, sectionHunks, scope), tied: false, trimmed: false };
    if (checked.tied) count('tied');
    const resolved = kept < limit ? checked.excerpt : undefined;
    judge?.record?.(body.trim(), resolved && formatExcerptReference(resolved), !!resolved && checked.trimmed);
    if (resolved) {
      kept++;
      count('kept');
      if (checked.trimmed) count('trimmed');
      out.push(`${prefix}${marker}excerpt`, `${prefix}${formatExcerptReference(resolved)}`, `${prefix}${marker}`);
    } else {
      count('dropped');
      if (out.length && close + 1 < lines.length) {
        const before = blank(out[out.length - 1]),
          after = blank(lines[close + 1]);
        // The paragraphs around a dropped fence stay one gap apart: a blank on each side loses one, none gains one.
        if (before && after) out.pop();
        else if (!before && !after) out.push(prefix.replace(/[ \t]+$/, ''));
      }
    }
    i = close;
  }
  if (!changed) return narrative;
  return out.join('\n').trim();
}

/**
 * The verification note's excerpt counts over several judging passes of the same sections (`judge(section, last)` for
 * each). Kept and trimmed come from the last pass; an excerpt an earlier pass trimmed counts as trimmed when the last
 * pass keeps its trimmed fence. Dropped counts each excerpt once, by section and reference as written, from any pass,
 * unless the last pass keeps it. So kept + dropped never counts one excerpt twice.
 */
export function excerptTally() {
  const sections = new Map<string, { dropped: Set<string>; trimmedTo: Set<string>; kept?: Map<string, boolean> }>();
  const of = (section: string) => {
    let entry = sections.get(section);
    if (!entry) sections.set(section, (entry = { dropped: new Set(), trimmedTo: new Set() }));
    return entry;
  };
  return {
    judge(section: string, last = false): ExcerptJudging {
      const entry = of(section);
      if (last) entry.kept = new Map();
      return {
        record: (from, to, trimmed) => {
          if (to === undefined) entry.dropped.add(from);
          else if (last) entry.kept?.set(from, trimmed || entry.trimmedTo.has(from));
          else if (trimmed) entry.trimmedTo.add(to);
        },
      };
    },
    counts(): { kept: number; trimmed: number; dropped: number } {
      const counts = { kept: 0, trimmed: 0, dropped: 0 };
      for (const entry of sections.values()) {
        const kept = entry.kept ?? new Map<string, boolean>();
        counts.kept += kept.size;
        counts.trimmed += [...kept.values()].filter(Boolean).length;
        counts.dropped += [...entry.dropped].filter((from) => !kept.has(from)).length;
      }
      return counts;
    },
  };
}

/** The excerpt fences a text holds, closed or not. */
export function countExcerpts(text: string): number {
  return text.split('\n').filter((line) => FENCE_OPEN.exec(line)?.[3] === 'excerpt').length;
}

/**
 * A section's narrative and its optional details (`Slide.details`), with their excerpts checked as one section: the
 * narrative first, then the details with the excerpts the narrative left of EXCERPT_MAX_PER_SECTION. An excerpt in the
 * details follows every rule an excerpt in the narrative does, and renders through the same shared diff.
 */
export function normalizeSectionExcerpts(
  section: { narrative: string; details?: unknown },
  sectionHunks: readonly DiffHunk[],
  scope: ExcerptScope = {},
  /** Judge relevance too: only where text is written (main's passes, drafts), never when it is shown. */
  judge?: ExcerptJudging
): { narrative: string; details?: string } {
  const narrative = normalizeNarrativeExcerpts(section.narrative, sectionHunks, scope, EXCERPT_MAX_PER_SECTION, judge);
  if (typeof section.details !== 'string') return { narrative };
  const left = Math.max(0, EXCERPT_MAX_PER_SECTION - countExcerpts(narrative));
  const details = normalizeNarrativeExcerpts(section.details, sectionHunks, scope, left, judge).trim();
  return { narrative, ...(details ? { details } : {}) };
}

/** The writer's directive for a section's optional details. */
export const DETAILS_DIRECTIVE = `DETAILS — details
"details" is optional depth, shown collapsed under the narrative: edge cases, other triggers, cleanup or ordering detail, and what the tests assert.
- Essential qualifications stay in the narrative. A reader who never opens the details must not be misled.
- Never restate the narrative or the code in other words. Add only what the visible text leaves out.
- Use a list for parallel items, such as separate edge cases. Keep connected reasoning in short paragraphs. Excerpt fences and term markers follow the narrative's rules, and its excerpts count toward the same limit.
- Return "" when there is nothing worth adding. Most sections need none.
`;

export const DETAILS_MAX_LENGTH = 6000;

/** A writer's details, trimmed; undefined when empty or not text. Too long is cut at a line, never mid-line. */
export function normalizeDetails(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  let details = value.trim();
  if (details.length > DETAILS_MAX_LENGTH) details = details.slice(0, details.lastIndexOf('\n', DETAILS_MAX_LENGTH)).trim();
  return details || undefined;
}
