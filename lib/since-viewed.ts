import { diffArrays } from 'diff';
import { readSavedPrint } from './review-prints';
import type { LocalViewedListed } from './local-viewed';

/**
 * "Since you viewed" lines: when a file reopens because its revision changed, the lines that changed between the
 * commit the reader last marked it Viewed at and the commit shown now. Both ends are commits, so what this computes for
 * a pair never changes, and is kept by `sinceViewedKey` for the session.
 *
 * Lines compare exactly, but for their line ending: a CRLF and an LF line with the same text are the same line.
 * Whitespace counts (indentation is code in some languages). Code that moved shows as removed at its old place and
 * changed at its new one: a line diff has no moves.
 */

/** Old lines removed since the reader viewed the file, with no new line in their place. */
export interface SinceRemoved {
  /** The new line the removed lines sat right above, one past the last line for lines removed at the end. */
  at: number;
  lines: readonly string[];
}
export type SinceViewedLines =
  | {
      kind: 'lines';
      /** New lines added or changed since the reader viewed the file. */
      changed: ReadonlySet<number>;
      /** Each run of consecutive changed lines, first and last. */
      runs: readonly (readonly [number, number])[];
      removed: readonly SinceRemoved[];
    }
  /** One side is past the limits below: nothing is highlighted, and the diff says so quietly. */
  | { kind: 'too-large' }
  /** A worktree file shown at an earlier version (an explanation written before an edit): nothing is compared. */
  | { kind: 'moved' };

/** Past this many lines on either side, or characters (as the noise comparison's limit), nothing is compared. */
export const SINCE_MAX_LINES = 20_000;
export const SINCE_MAX_CHARACTERS = 400_000;
/**
 * Past this many lines added and removed between the two commits, the comparison gives up: too much changed to be
 * useful. It runs once per pair on the renderer; at this limit, a file that changed every line gives up in about 150 ms.
 */
export const SINCE_MAX_EDITS = 2_000;

/** A text's lines without line feeds or the CR of a CRLF; a final line feed ends the last line (as `afterLines`). */
export function sinceLines(text: string): string[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/** What changed from the text the reader viewed to the text shown now, in the new text's line numbers. */
export function sinceViewedLines(viewed: string, now: string): SinceViewedLines {
  if (viewed.length > SINCE_MAX_CHARACTERS || now.length > SINCE_MAX_CHARACTERS) return { kind: 'too-large' };
  const before = sinceLines(viewed),
    after = sinceLines(now);
  if (
    before.length > SINCE_MAX_LINES ||
    after.length > SINCE_MAX_LINES ||
    Math.abs(before.length - after.length) > SINCE_MAX_EDITS
  )
    return { kind: 'too-large' };
  // The same lines at both ends are not compared: most pushes change a little of a file.
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const parts = diffArrays(before.slice(head, before.length - tail), after.slice(head, after.length - tail), {
    maxEditLength: SINCE_MAX_EDITS,
  });
  if (!parts) return { kind: 'too-large' };
  const changed = new Set<number>();
  const runs: [number, number][] = [];
  const removed: SinceRemoved[] = [];
  // The next new line, 1-based.
  let line = head + 1;
  parts.forEach((part, index) => {
    const count = part.value.length;
    if (part.added) {
      for (let n = line; n < line + count; n++) changed.add(n);
      runs.push([line, line + count - 1]);
      line += count;
      return;
    }
    if (part.removed) {
      // Removed lines with new ones in their place changed; only those with none are removed.
      const replaced = (index + 1 < parts.length && parts[index + 1].added) || (index > 0 && parts[index - 1].added);
      if (!replaced) removed.push({ at: line, lines: part.value });
      return;
    }
    line += count;
  });
  return { kind: 'lines', changed, runs, removed };
}

/** Where `sinceViewedLines` is kept for one file: the PR, the path, and the two commits. */
export const sinceViewedKey = (url: string, path: string, viewedSha: string, headSha: string) =>
  JSON.stringify(['since-viewed', url, path, viewedSha, headSha]);

/**
 * Whether a failed read will fail the same way every time: the side is not text, too large, or its revision is no
 * longer listed. Any other failure (offline, a rate limit, a cancelled read) can pass, and is tried again.
 */
export function definiteFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /too large to preview|binary file has no text preview|not UTF-8 text|Reload this PR/.test(message);
}

/** Drops the oldest entries of `kept` (oldest first) past `max`, but never one in `pinned`. */
export function trimKept<K, V>(kept: Map<K, V>, max: number, pinned: { has: (key: K) => boolean }) {
  for (const key of [...kept.keys()]) {
    if (kept.size <= max) break;
    if (!pinned.has(key)) kept.delete(key);
  }
}

/** A PR file revision the reader marked Viewed. */
export interface ViewedRevision {
  url: string;
  path: string;
  baseSha: string;
  headSha: string;
  /** When the mark was made; 0 for a mark saved before marks kept their time. */
  at: number;
  /**
   * A worktree file's version (lib/local-viewed.ts): the blob SHA of the bytes viewed, kept in the app's storage. Its
   * `baseSha` and `headSha` are empty: a worktree's revision key does not change with its content.
   */
  sha?: string;
}
/** The progress state the lookup reads (lib/file-view-progress.ts `Progress`). */
export interface ViewedMarks {
  aliases: Readonly<Record<string, string>>;
  marks: Readonly<Partial<Record<string, boolean>>>;
  prints?: Readonly<Record<string, string>>;
}

/**
 * The revision whose Viewed mark the reader made last among `revisions`, the file's registered revisions in the same PR
 * (by path, or the path it was renamed from) in the order they were registered, when the file is not Viewed at
 * `fileKey`. Only revisions registered before `fileKey` count: an older revision on screen (an explanation of an
 * earlier push) never compares backwards against a later one. A revision whose content is this one's (the same alias)
 * is the same review, not an earlier one. Between marks of the same time, or marks saved without one, the later
 * registered wins. Undefined when the file is Viewed here, has no earlier Viewed mark, `fileKey` is not registered (its
 * place in the order is not known), or it is not a PR file revision (a commit's, a stack's or a topic's key).
 */
export function lastViewedRevision(
  state: ViewedMarks,
  fileKey: string,
  revisions: readonly string[]
): ViewedRevision | undefined {
  if (!fileKey.startsWith('["')) return undefined;
  const own = state.aliases[fileKey] ?? fileKey;
  if (state.marks[own] || state.marks[fileKey]) return undefined;
  const shown = revisions.indexOf(fileKey);
  if (shown < 0) return undefined;
  let best: ViewedRevision | undefined;
  for (const revision of revisions.slice(0, shown)) {
    const resolved = state.aliases[revision] ?? revision;
    if (resolved === own || !(state.marks[resolved] || state.marks[revision])) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(revision);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || parsed.length !== 4 || !parsed.every((part) => typeof part === 'string')) continue;
    const [url, path, baseSha, headSha] = parsed;
    const at = readSavedPrint(state.prints?.[resolved])?.at ?? 0;
    // The newest mark wins; between marks of the same time, the later registered.
    if (!best || at >= best.at) best = { url, path, baseSha, headSha, at };
  }
  return best;
}

/**
 * A worktree file's `lastViewedRevision` (lib/local-viewed.ts): the version the reader marked Viewed last, among the
 * versions viewed, when the file is not Viewed now. A version counts while its content key still has its mark (an
 * untick takes it back, as a PR revision's), its text is still kept, and it is not the content shown now (by alias or
 * by bytes).
 */
export function lastViewedVersion(
  state: ViewedMarks,
  fileKey: string,
  versions: readonly LocalViewedListed[],
  shownSha?: string
): ViewedRevision | undefined {
  const own = state.aliases[fileKey] ?? fileKey;
  if (state.marks[own] || state.marks[fileKey]) return undefined;
  let best: LocalViewedListed | undefined;
  for (const version of versions) {
    if (!version.kept || version.content === own || !state.marks[version.content]) continue;
    if (shownSha && version.sha === shownSha) continue;
    if (!best || version.at > best.at) best = version;
  }
  return best && { url: best.url, path: best.path, baseSha: '', headSha: '', at: best.at, sha: best.sha };
}
