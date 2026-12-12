import { parseDiffLines } from './diff-lines';
import { prepareReviewHunk } from './review-diff';
import type { DiffHunk, FileMetadata, InlineExplanation } from './types';

/** Give the model the same coordinates used by the diff renderer, without duplicating source. */
export function numberExplanationDiffs(context: string): string {
  return context.replace(/<(diff_hunks|full_diff)>([\s\S]*?)<\/\1>/g, (_, tag: string, body: string) => {
    const output: string[] = [];
    let header = '';
    let pending: string[] = [];
    const flush = () => {
      if (!header) return;
      output.push(header);
      for (const line of parseDiffLines(header, pending.join('\n'))) {
        const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
        output.push(`[L:${line.baseLineNumber ?? '-'} R:${line.headLineNumber ?? '-'}] ${prefix}${line.text}`);
      }
      header = '';
      pending = [];
    };
    for (const line of body.split('\n')) {
      if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) {
        flush();
        header = line;
      } else if (
        /^diff --git /.test(line) ||
        /^--- .* \((?:added|modified|deleted|renamed)\) \[hunk-\d+\]$/.test(line)
      ) {
        flush();
        output.push(line);
      } else if (header) {
        if (line.startsWith('\\ No newline at end of file')) continue;
        pending.push(line);
      } else output.push(line);
    }
    flush();
    return `<${tag}>${output.join('\n')}\n</${tag}>`;
  });
}

/**
 * Selective line notes of explanations written before symbol notes (lib/symbol-notes.ts), which new explanations no
 * longer write. Saved notes stay pinned to their saved coordinates and show only where the path, side, line and quoted
 * code still match a hunk. Never relocate them when loading a review.
 */
export function normalizeInlineExplanations(
  value: unknown,
  hunks: DiffHunk[],
  files: Pick<FileMetadata, 'filename' | 'status'>[] = []
): InlineExplanation[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  const status = new Map(files.map((file) => [file.filename, file.status]));
  const source = new Map<
    string,
    { filePath: string; side: 'LEFT' | 'RIGHT'; line: number; changed: boolean; codes: Set<string> }
  >();
  for (const hunk of hunks) {
    for (const line of prepareReviewHunk(hunk, status.get(hunk.filePath))?.lines ?? []) {
      for (const side of ['LEFT', 'RIGHT'] as const) {
        const number = side === 'LEFT' ? line.baseLineNumber : line.headLineNumber;
        if (number == null) continue;
        const key = JSON.stringify([hunk.filePath, side, number]);
        const code = line.text.trim();
        const changed = line.type !== 'context';
        const previous = source.get(key);
        // Expanded saved hunks can contain stale neighboring context. An explicit
        // addition/deletion owns that coordinate; equal-priority conflicts stay ambiguous.
        if (!previous || (changed && !previous.changed)) {
          source.set(key, { filePath: hunk.filePath, side, line: number, changed, codes: new Set([code]) });
        } else if (changed === previous.changed) previous.codes.add(code);
      }
    }
  }
  const matches = (filePath: string, side: string, line: number, code: string) => {
    const entry = source.get(JSON.stringify([filePath, side, line]));
    return entry?.codes.size === 1 && entry.codes.has(code);
  };
  const result: InlineExplanation[] = [];
  const texts = new Set<string>();
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object') continue;
    const entry = candidate as Record<string, unknown>;
    if (
      typeof entry.filePath !== 'string' ||
      !Number.isSafeInteger(entry.line) ||
      (entry.line as number) < 1 ||
      (entry.side !== 'LEFT' && entry.side !== 'RIGHT') ||
      typeof entry.code !== 'string' ||
      typeof entry.text !== 'string'
    )
      continue;
    const { filePath, side } = entry;
    const line = entry.line as number;
    const code = entry.code.trim();
    const text = entry.text.replace(/\s+/g, ' ').trim();
    if (!code || !text || text.length > 320 || text.split(/\s+/).length > 45 || texts.has(text.toLowerCase())) continue;
    if (!matches(filePath, side, line, code)) continue;
    result.push({ filePath, line, side, code, text });
    texts.add(text.toLowerCase());
  }
  return result;
}
