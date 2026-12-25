import { parseDiffLines } from './diff-lines';
import { buildGroundingMaterial, codeSpans, ungroundedInSpan, type GroundingSources } from './explanation-grounding';
import type { SectionTerms } from './explanation-terms';
import type { DiffHunk, ReviewCheck } from './types';

/**
 * Exact checks for model output that points at code, run in code before the reader sees it. Each place keeps the
 * existing checks where they already hold (excerpts, diagram evidence, research citations, hunk tags, file summaries);
 * these cover the ones that had none, or only a silent one:
 *
 * - a review check's `filePath` and `startLine`: the file is in the section's hunks and the line is one of their lines;
 * - a term definition's code spans: each names code in the section's sources;
 * - a symbol note's code spans: each names code in that symbol's own source.
 *
 * Fail closed: a review check loses its anchor (its text stays, as a check with no line, and the grounding pass has
 * already checked it); a term or a symbol note is left out. Every drop keeps a short reason, and the drops are counted
 * as `GroundingStats.dropped` (lib/explanation-grounding-pass.ts), which Activity and the verification note show. Pure.
 */

export type AnchorDropKind = 'review-check' | 'term' | 'symbol-note';

export interface AnchorDrop {
  kind: AnchorDropKind;
  /** What failed, for the console and tests: never shown as prose. */
  reason: string;
}

/**
 * A section's review checks with every anchor that does not land on one of its hunks' lines removed. A check with no
 * anchor at all (a cross-cutting check) is kept as it is and not counted. Line numbers read as the diff numbers them:
 * new-side for added and context lines, old-side for removed ones (lib/diff-lines.ts), as SlideView's pins do.
 */
export function checkReviewCheckAnchors(
  checks: readonly ReviewCheck[] | undefined,
  hunks: readonly Pick<DiffHunk, 'filePath' | 'hunkHeader' | 'content'>[]
): { checks: ReviewCheck[]; dropped: AnchorDrop[] } {
  const dropped: AnchorDrop[] = [];
  const lines = new Map<string, Set<number>>();
  const linesOf = (filePath: string) => {
    let set = lines.get(filePath);
    if (!set) {
      set = new Set<number>();
      for (const hunk of hunks)
        if (hunk.filePath === filePath)
          for (const line of parseDiffLines(hunk.hunkHeader, hunk.content)) set.add(line.lineNumber);
      lines.set(filePath, set);
    }
    return set;
  };
  const files = new Set(hunks.map((hunk) => hunk.filePath));
  const out = (checks ?? []).map((check) => {
    const { filePath, startLine } = check;
    if (filePath == null && startLine == null) return check;
    const reason =
      typeof filePath !== 'string' || !filePath
        ? 'a line with no file'
        : !files.has(filePath)
          ? `${filePath} is not in the section's diff`
          : typeof startLine !== 'number' || !Number.isSafeInteger(startLine) || startLine < 1
            ? `${filePath}: no valid line`
            : !linesOf(filePath).has(startLine)
              ? `${filePath}:${startLine} is outside the section's hunks`
              : undefined;
    if (!reason) return check;
    dropped.push({ kind: 'review-check', reason });
    const copy = { ...check };
    delete copy.filePath;
    delete copy.startLine;
    return copy;
  });
  return { checks: out, dropped };
}

/** The code spans in `text` that name code `material` lacks, as the grounding check reads a span. */
function ungroundedSpans(text: string, material: () => ReturnType<typeof buildGroundingMaterial>): string[] {
  return codeSpans(text).flatMap((span) => ungroundedInSpan(span.content, material(), text).map((item) => item.text));
}

/** Material built once, and only when a text has a code span to check. */
function lazyMaterial(sources: GroundingSources) {
  let material: ReturnType<typeof buildGroundingMaterial> | undefined;
  return () => (material ??= buildGroundingMaterial(sources));
}

/**
 * A writer's terms without the ones whose name or definition quotes code its section's sources lack. Only code spans
 * are checked: a term is a concept, and its plain words may come from outside the code. Undefined when none is left.
 */
export function checkTermCode(
  terms: SectionTerms | undefined,
  sources: GroundingSources
): { terms: SectionTerms | undefined; dropped: AnchorDrop[] } {
  if (!terms) return { terms, dropped: [] };
  const material = lazyMaterial(sources);
  const dropped: AnchorDrop[] = [];
  const kept: SectionTerms = {};
  for (const [id, term] of Object.entries(terms)) {
    const missing = [...ungroundedSpans(term.name, material), ...ungroundedSpans(term.text, material)];
    if (missing.length)
      dropped.push({ kind: 'term', reason: `${id}: ${missing.join(', ')} not in the section's sources` });
    else kept[id] = term;
  }
  return { terms: Object.keys(kept).length ? kept : undefined, dropped };
}

/**
 * Whether a symbol note's code spans all name code in the symbol's own source (its old and new text): the source its
 * note was written from. The reason when one does not; undefined when the note passes.
 */
export function symbolNoteCodeProblem(
  note: { does?: string; changed?: string },
  symbol: { name: string; before?: string; after?: string }
): string | undefined {
  const text = [note.does ?? '', note.changed ?? ''].join('\n');
  if (!codeSpans(text).length) return undefined;
  const material = lazyMaterial({ diff: [symbol.before ?? '', symbol.after ?? ''].filter(Boolean) });
  const missing = ungroundedSpans(text, material);
  return missing.length ? `${symbol.name}: ${missing.join(', ')} not in its source` : undefined;
}
