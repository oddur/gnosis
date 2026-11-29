import { rangeBlockHunks } from './explanation-ranges';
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
 * context Changes shows around them). A range that overlaps those lines is clamped to the one hunk it overlaps most,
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
export function resolveExcerpt(ref: ExcerptReference, sectionHunks: readonly DiffHunk[]): ResolvedExcerpt | undefined {
  const own = sectionHunks.filter((hunk) => hunk.filePath === ref.filePath);
  if (!own.length) return undefined;
  const lineOf = (line: { baseLineNumber: number | null; headLineNumber: number | null }) =>
    ref.side === 'after' ? line.headLineNumber : line.baseLineNumber;
  let best:
    | { patch: string; lines: NonNullable<ReturnType<typeof prepareReviewHunk>>['lines']; hits: number }
    | undefined;
  for (const hunk of rangeBlockHunks(own).hunks) {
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
export function resolveExcerptFence(body: string, sectionHunks: readonly DiffHunk[]): ResolvedExcerpt | undefined {
  const lines = body.split('\n').filter((line) => line.trim());
  if (lines.length !== 1) return undefined;
  const ref = parseExcerptReference(lines[0]);
  return ref && resolveExcerpt(ref, sectionHunks);
}

const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;

/**
 * A narrative with its excerpts checked against the section's hunks: each that resolves is rewritten to its clamped
 * range, the rest, and any past EXCERPT_MAX_PER_SECTION, are removed with their fence. Other fences are left alone.
 */
export function normalizeNarrativeExcerpts(narrative: string, sectionHunks: readonly DiffHunk[]): string {
  if (!/excerpt/.test(narrative)) return narrative;
  const lines = narrative.split('\n');
  const out: string[] = [];
  let kept = 0;
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open) {
      out.push(lines[i]);
      continue;
    }
    const [, indent, marker, info] = open;
    const closing = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*$`);
    let close = i + 1;
    while (close < lines.length && !closing.test(lines[close])) close++;
    const block = lines.slice(i, Math.min(close + 1, lines.length));
    if (info !== 'excerpt') {
      out.push(...block);
      i = close;
      continue;
    }
    changed = true;
    const resolved =
      close < lines.length && kept < EXCERPT_MAX_PER_SECTION
        ? resolveExcerptFence(lines.slice(i + 1, close).join('\n'), sectionHunks)
        : undefined;
    if (resolved) {
      kept++;
      out.push(`${indent}${marker}excerpt`, `${indent}${formatExcerptReference(resolved)}`, `${indent}${marker}`);
    } else if (out.length && !out[out.length - 1].trim() && !lines[close + 1]?.trim()) {
      // A dropped fence takes one of its blank lines with it, so the paragraphs around it stay one gap apart.
      out.pop();
    }
    i = close;
  }
  if (!changed) return narrative;
  return out.join('\n').trim();
}
