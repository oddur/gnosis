import { rangeBlockHunks, type SliceOwners } from './explanation-ranges';
import { peekHunks } from './review-peek';
import { prepareReviewHunk } from './review-diff';
import type { DiffHunk } from './types';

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
 * resolved from the PR's diff are.
 */

export const EXCERPT_MAX_PER_SECTION = 2;
export const EXCERPT_MAX_LINES = 12;
export const EXCERPT_MAX_ROWS = 20;

export const EXCERPT_DIRECTIVE = `CODE EXCERPTS — narrative
When a paragraph explains specific lines, you may show them right below it with a fenced block whose info string is excerpt and whose only line is the exact diff path and a line range:
\`\`\`excerpt
src/queue.ts:40-46
\`\`\`
- Use new-side numbers (the R: labels). For lines that exist only in removed code, prefix the range with a dash and use L: numbers: src/queue.ts:-30-34. A single line is src/queue.ts:47.
- At most ${EXCERPT_MAX_PER_SECTION} excerpts per section, each at most ${EXCERPT_MAX_LINES} lines, only from THIS section's own hunks, only the lines the paragraph is about. Never repeat a whole hunk; the reader sees the hunks beside the narrative. Most sections need none.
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
    filePath: ref.filePath,
    side: ref.side,
    start,
    end,
    hunks,
    additions: rows.filter((row) => row.startsWith('+')).length,
    deletions: rows.filter((row) => row.startsWith('-')).length,
  };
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
const FENCE_OPEN = /^((?:[ \t]*>)*[ \t]*)(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;

/**
 * A narrative with its excerpts checked against the section's hunks: each that resolves is rewritten to its clamped
 * range, the rest, and any past EXCERPT_MAX_PER_SECTION, are removed with their fence. An excerpt fence that never
 * closes loses only its opening and reference lines; the text after it stays. Other fences are left alone. The
 * renderer runs this too, on saved narratives, so the limit holds wherever a fence sits.
 */
export function normalizeNarrativeExcerpts(
  narrative: string,
  sectionHunks: readonly DiffHunk[],
  scope: ExcerptScope = {},
  /** How many excerpts this text may keep: a section's details get what its narrative left (`normalizeSectionExcerpts`). */
  limit = EXCERPT_MAX_PER_SECTION
): string {
  if (!/excerpt/.test(narrative)) return narrative;
  const lines = narrative.split('\n');
  const out: string[] = [];
  const blank = (line: string | undefined) => line !== undefined && !line.replace(/^(?:[ \t]*>)*/, '').trim();
  let kept = 0;
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open) {
      out.push(lines[i]);
      continue;
    }
    const [, prefix, marker, info] = open;
    const closing = new RegExp(`^(?:[ \\t]*>)*[ \\t]*${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*$`);
    let close = i + 1;
    while (close < lines.length && !closing.test(lines[close])) close++;
    if (info !== 'excerpt') {
      out.push(...lines.slice(i, close + 1));
      i = close;
      continue;
    }
    changed = true;
    if (close >= lines.length) {
      // Never closed: drop the opening and its reference line, keep what follows as text.
      if (i + 1 < lines.length && parseExcerptReference(lines[i + 1].replace(/^(?:[ \t]*>)*/, ''))) i += 1;
      continue;
    }
    const resolved =
      kept < limit
        ? resolveExcerptFence(
            lines
              .slice(i + 1, close)
              .map((line) => line.replace(/^(?:[ \t]*>)*/, ''))
              .join('\n'),
            sectionHunks,
            scope
          )
        : undefined;
    if (resolved) {
      kept++;
      out.push(`${prefix}${marker}excerpt`, `${prefix}${formatExcerptReference(resolved)}`, `${prefix}${marker}`);
    } else if (out.length && close + 1 < lines.length) {
      const before = blank(out[out.length - 1]),
        after = blank(lines[close + 1]);
      // The paragraphs around a dropped fence stay one gap apart: a blank on each side loses one, none gains one.
      if (before && after) out.pop();
      else if (!before && !after) out.push(prefix.replace(/[ \t]+$/, ''));
    }
    i = close;
  }
  if (!changed) return narrative;
  return out.join('\n').trim();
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
  scope: ExcerptScope = {}
): { narrative: string; details?: string } {
  const narrative = normalizeNarrativeExcerpts(section.narrative, sectionHunks, scope);
  if (typeof section.details !== 'string') return { narrative };
  const left = Math.max(0, EXCERPT_MAX_PER_SECTION - countExcerpts(narrative));
  const details = normalizeNarrativeExcerpts(section.details, sectionHunks, scope, left).trim();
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
