import { codeHoldsItem, codeSpans, spanItems } from './explanation-grounding';

/**
 * Whether a resolved code excerpt earns its place under its paragraph. Deterministic and fail closed: an excerpt that
 * no rule keeps is dropped (its fence only, never the paragraph). It runs only where text is written (main's passes
 * and drafts, lib/explanation-excerpts.ts `ExcerptJudging`), which save the judged fence; the app and the export only
 * resolve saved fences, so they agree whatever the reader's context setting is.
 *
 * (a) Tied: the excerpt's lines hold at least one name, path or value that the paragraph above it puts in backticks,
 *     read as the grounding check reads them (`name()`, `Foo.bar`, quoted strings). No backticked name: dropped.
 * (b) Size: at most EXCERPT_FOCUS_LINES lines. Up to the resolver's cap only when the lines are one control-flow block
 *     (they open at a guard, branch, loop, try or function header and end at its close). Otherwise the excerpt is
 *     trimmed to the lines that hold the named items, with at most one line of context on each side.
 * (c) Not a repeat: an excerpt over more than half of a hunk the section shows beside the prose is trimmed as in (b);
 *     when that is still over half, it is dropped, unless the hunk is at most EXCERPT_FOCUS_LINES lines.
 * (d) Data files (JSON, YAML, TOML, CSV, lockfiles and the like): only the lines that hold a named key or value, at
 *     most EXCERPT_DATA_LINES.
 */

export const EXCERPT_FOCUS_LINES = 6;
export const EXCERPT_DATA_LINES = 3;

const DATA_FILE =
  /\.(?:json|jsonc|json5|ya?ml|toml|csv|tsv|lock|ini|cfg|conf|properties|plist|xml|snap|env)$|(?:^|\/)(?:[\w.-]+\.lock|go\.sum|Gemfile\.lock|\.env[\w.-]*)$/i;

export const isDataFile = (filePath: string) => DATA_FILE.test(filePath);

/**
 * One row of the resolved excerpt and the lines on the excerpt's side a range needs to show it: its own line, or for a
 * row of the other side (a removed line in a new-side excerpt) the lines around it, since a range shows such a row
 * only between two of its lines.
 */
export interface ExcerptRow {
  lines: number[];
  text: string;
  /** The row has a line on the excerpt's side. */
  own: boolean;
}

export interface ExcerptCandidate {
  filePath: string;
  start: number;
  end: number;
  rows: ExcerptRow[];
  /** Lines on the excerpt's side of the hunk it is cut from, as the code column shows that hunk. */
  hunkLines: number;
  /** The hunk's next line on the excerpt's side after the excerpt; undefined when the hunk ends there. */
  next?: string;
}

export type ExcerptVerdict =
  | { keep: true; start: number; end: number; trimmed: boolean }
  | { keep: false; reason: 'untied' | 'repeat'; tied: boolean };

/** The items a paragraph names in backticks. */
export function paragraphItems(paragraph: string) {
  return codeSpans(paragraph).flatMap((span) => spanItems(span.content));
}

const HEADER =
  /^(?:\}\s*)?(?:(?:else\s+)?if\b|else\b|elif\b|for\b|foreach\b|while\b|do\b|switch\b|match\b|try\b|catch\b|finally\b|guard\b|unless\b|loop\b|with\b|using\b|select\b|(?:(?:export|default|public|private|protected|internal|static|async|override|abstract|final|pub(?:\([^)]*\))?|unsafe|extern|inline|virtual)\s+)*(?:function\b|def\b|fn\b|func\b|class\b|impl\b|struct\b|enum\b|interface\b|(?:const|let|var)\s+[\w$]+\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*(?::[^=]+)?=>|[\w$]+\s*(?:<[^>]*>)?\s*\([^;]*$))/;

/** The code with strings and line comments blanked, so their braces do not count. */
const bare = (code: string) =>
  code
    .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""')
    .replace(/\/\/.*$|(?:^|\s)#(?![[{!]).*$/, '')
    .trim();

/**
 * Whether the lines are one control-flow block: a header, and braces that close only on the last line. An indented
 * block (Python) closes where the next line (`next`, undefined at the hunk's end) is indented no deeper than the header.
 */
export function isControlBlock(lines: readonly string[], next?: string): boolean {
  if (lines.length < 2 || !HEADER.test(lines[0].trim())) return false;
  // Indented (Python and the like): a header ending in ':' and every later line indented under it.
  if (/:\s*(?:#.*)?$/.test(bare(lines[0])) && !/[{}]/.test(bare(lines[0]))) {
    const indent = (line: string) => line.length - line.trimStart().length;
    const closes = next === undefined || (!!next.trim() && indent(next) <= indent(lines[0]));
    return closes && lines.slice(1).every((line) => !line.trim() || indent(line) > indent(lines[0]));
  }
  let depth = 0,
    peak = 0;
  for (let i = 0; i < lines.length; i++) {
    for (const ch of bare(lines[i])) {
      depth += ch === '{' ? 1 : ch === '}' ? -1 : 0;
      peak = Math.max(peak, depth);
      if (depth < 0) return false;
    }
    // The block closes here: one block only when this is the last line.
    if (peak > 0 && depth === 0) return i === lines.length - 1;
  }
  return false;
}

/** The verdict on one resolved excerpt under the paragraph above it. */
export function judgeExcerpt(excerpt: ExcerptCandidate, paragraph: string): ExcerptVerdict {
  const items = paragraphItems(paragraph);
  const hits = excerpt.rows.filter((row) => items.some((item) => codeHoldsItem(row.text, item))).flatMap((row) => row.lines);
  if (!hits.length) return { keep: false, reason: 'untied', tied: false };
  const first = Math.min(...hits),
    last = Math.max(...hits);
  // The named lines with a line of context each side; too long, the named lines alone, then the first of them.
  const focus = (): [number, number] => {
    const range: [number, number] = [Math.max(excerpt.start, first - 1), Math.min(excerpt.end, last + 1)];
    return range[1] - range[0] + 1 > EXCERPT_FOCUS_LINES ? [first, Math.min(last, first + EXCERPT_FOCUS_LINES - 1)] : range;
  };
  const repeats = ([start, end]: [number, number]) =>
    excerpt.hunkLines > EXCERPT_FOCUS_LINES && end - start + 1 > excerpt.hunkLines / 2;
  let range: [number, number] = [excerpt.start, excerpt.end];
  if (isDataFile(excerpt.filePath)) range = [first, Math.min(last, first + EXCERPT_DATA_LINES - 1)];
  else if (excerpt.end - excerpt.start + 1 > EXCERPT_FOCUS_LINES) {
    const own = excerpt.rows.filter((row) => row.own).map((row) => row.text);
    if (!isControlBlock(own, excerpt.next)) range = focus();
  }
  // A repeat gets the trim before it is dropped, then the named lines alone (a removed line's neighbours included, so
  // a changed pair keeps both sides).
  if (repeats(range)) range = focus();
  if (repeats(range)) range = [first, Math.min(last, first + EXCERPT_FOCUS_LINES - 1)];
  if (repeats(range)) return { keep: false, reason: 'repeat', tied: true };
  const [start, end] = range;
  return { keep: true, start, end, trimmed: start !== excerpt.start || end !== excerpt.end };
}
