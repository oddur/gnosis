import { publicApiFromOutlines, publicApiFromPatch, publicApiLanguage, type ApiSide, type PublicApiFile } from './public-api';
import { syntaxLanguage, type SyntaxDefinition } from './syntax-scope';

/**
 * Each changed file's definitions on both sides, read once per explanation in the main process's tree-sitter worker
 * (src/conflict-checks.ts), for the explanation's public API changes (#397, lib/public-api.ts), its writers' whole
 * functions and affected symbols (#399, lib/context-builder.ts) and its symbol notes (lib/symbol-notes.ts).
 *
 * A side is present only when its text was read and parsed: an added file has no old side and a deleted one no new
 * side. A language that is off, a file over the parser's limits or one that did not parse has no side.
 */
export interface ExplanationOutline {
  path: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  before?: ApiSide;
  after?: ApiSide;
}

/** The files an explanation's hunks touch, with their status, in the hunks' order. */
export function outlineFiles(hunks: readonly { filePath: string; fileStatus: ExplanationOutline['status'] }[]) {
  const files = new Map<string, ExplanationOutline['status']>();
  for (const hunk of hunks) if (!files.has(hunk.filePath)) files.set(hunk.filePath, hunk.fileStatus);
  return [...files].map(([path, status]) => ({ path, status }));
}

/**
 * Reads the definitions of each file's sides, one file at a time. `skip` leaves a file out (a generated one). Stops at
 * `signal`; a side `definitions` does not answer is absent.
 */
export async function readExplanationOutlines(
  files: readonly { path: string; status: ExplanationOutline['status'] }[],
  before: Record<string, string>,
  after: Record<string, string>,
  /** `lane` is which of the `concurrency` readers asks: one worker each, so they parse side by side. */
  definitions: (path: string, text: string, lane: number) => Promise<SyntaxDefinition[] | undefined>,
  options: { skip?: (path: string) => boolean; signal?: AbortSignal; concurrency?: number; limit?: number } = {}
): Promise<Map<string, ExplanationOutline>> {
  const outlines = new Map<string, ExplanationOutline>();
  const text = (record: Record<string, string>, path: string) => (Object.hasOwn(record, path) ? record[path] : undefined);
  // Past `limit` files, the rest keep their hunks and excerpts: planning never waits on a huge PR's parses.
  const wanted = files.filter(({ path }) => syntaxLanguage(path) && !options.skip?.(path)).slice(0, options.limit ?? Infinity);
  let next = 0;
  const lane = async (index: number) => {
    while (next < wanted.length && !options.signal?.aborted) {
      const { path, status } = wanted[next++];
      const outline: ExplanationOutline = { path, status };
      const beforeText = status === 'added' ? undefined : text(before, path);
      const afterText = status === 'deleted' ? undefined : text(after, path);
      if (beforeText !== undefined) {
        const found = await definitions(path, beforeText, index);
        if (found) outline.before = { text: beforeText, definitions: found };
      }
      if (afterText !== undefined) {
        const found = await definitions(path, afterText, index);
        if (found) outline.after = { text: afterText, definitions: found };
      }
      if (outline.before || outline.after) outlines.set(path, outline);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 1) }, (_, index) => lane(index)));
  // In the files' order, whichever lane read each.
  return new Map(wanted.flatMap(({ path }) => { const outline = outlines.get(path); return outline ? [[path, outline] as const] : []; }));
}

/** Whether the outline has every side its status needs: the new side of an added file, both of a modified one. */
export function completeOutline(outline: ExplanationOutline | undefined): boolean {
  if (!outline) return false;
  if (outline.status === 'added') return !!outline.after;
  if (outline.status === 'deleted') return !!outline.before;
  return !!outline.before && !!outline.after;
}

/**
 * The explanation's public API changes (#397): from both versions of each file where they were read, else from the
 * file's hunks, marked partial. Files in languages without rules are not listed; files whose API did not change are
 * listed with no changes, so a caller can tell a checked file from one that was not.
 */
export function explanationPublicApi(
  hunks: readonly { filePath: string; fileStatus: ExplanationOutline['status']; hunkHeader: string; content: string }[],
  outlines: ReadonlyMap<string, ExplanationOutline>
): PublicApiFile[] {
  const out: PublicApiFile[] = [];
  for (const { path, status } of outlineFiles(hunks)) {
    if (!publicApiLanguage(path)) continue;
    const outline = outlines.get(path);
    const whole = completeOutline(outline) ? publicApiFromOutlines(path, status, outline?.before, outline?.after) : undefined;
    if (whole) {
      out.push(whole);
      continue;
    }
    const patch = hunks
      .filter((hunk) => hunk.filePath === path)
      .map((hunk) => `${hunk.hunkHeader}\n${hunk.content}`)
      .join('\n');
    const partial = publicApiFromPatch(path, status, patch);
    if (partial) out.push(partial);
  }
  return out;
}
