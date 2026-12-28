import { diffArrays, structuredPatch } from 'diff';
import type { InterdiffFile } from './since-review';

/**
 * "Changes since your review" after a rebase or a merge from the base (lib/since-review.ts). A straight comparison of
 * the baseline with the head then holds the base's own changes too: the commits the rebase moved the PR onto, or the
 * ones the merge brought in. This compares the PR's own change instead, as `git range-diff` does: the PR's patch at the
 * baseline (from the fork point `oldBase` to the baseline) against its patch now (from `newBase` to the head).
 *
 * Each file of either patch gets the PR's old change replayed onto the new fork point (a three-way merge of the file at
 * `oldBase`, at `newBase` and at the baseline), and the comparison is from that file to the head's. Changes the base
 * made drop out, since they are on both sides; what the author changed since the review stays, in the head's lines.
 *
 * Fail closed: a file whose replay conflicts, that is binary or too large, or that a rename makes unclear has no patch,
 * so every hunk of it reads as changed ("no line details"). Too many files to read, or a base that was itself rewritten,
 * gives `rewritten`, and the caller keeps today's fallback. Nothing here ever reads as "nothing changed" for lack of an
 * answer.
 */

/** A file of a tree comparison, as the local clone and GitHub's compare list it. `sha` is its blob on the new side. */
export interface PatchEntry {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
  sha?: string | null;
}

/** The three comparisons the replay reads: the PR's patch then and now, and what the base changed between. */
export interface RangeInput {
  /** `oldBase..baseline`: the PR's change at the review. */
  before: readonly PatchEntry[];
  /** `newBase..head`: the PR's change now. */
  after: readonly PatchEntry[];
  /** `oldBase..newBase`: what the base changed. A file not listed is the same at both fork points. */
  upstream: readonly PatchEntry[];
}

/** The commits each file is read at. */
export interface RangeCommits {
  oldBase: string;
  newBase: string;
  baseline: string;
  head: string;
}

/** A file's text at a commit; null when the file is not there. Throws when it can't be read (the read is retried). */
export type TextAt = (commit: string, path: string) => Promise<string | null>;
/** Thrown by a `TextAt` for a file that is binary or too large: that file alone has no line details. */
export class UnreadableText extends Error {}

/** Files whose texts may be read for one comparison: more, and the whole comparison falls back (fail closed). */
export const MAX_TEXT_FILES = 60;
/** Characters a side may have: a longer file has no line details. */
export const MAX_TEXT_CHARACTERS = 1_000_000;
/**
 * Characters a side may have where its lines are diffed here (a replay runs three line diffs, in the main process): a
 * longer one has no line details. Lower than `MAX_TEXT_CHARACTERS`, so one replay stays short.
 */
export const MAX_REPLAY_CHARACTERS = 250_000;
/**
 * The most edits a line diff makes before it gives up: that file has no line details. These diffs run in the main
 * process, and a diff's worst case grows with the square of this: at 2,000 one gives up in about a tenth of a second,
 * at 20,000 it took seconds. A comparison with more changed lines than this in one file is not one to read line by line.
 */
export const MAX_EDIT_LENGTH = 2_000;

/** Lines with their line ends, so a missing newline at the end is a difference of its own. */
export function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

interface Region {
  start: number;
  end: number;
  lines: string[];
  side: 0 | 1;
}
/**
 * Where `next` differs from `base`, by `base`'s lines: each region replaces `base[start, end)` with `lines`. Undefined
 * when the line diff gives up (too many edits): it runs in the main process, so it is bounded.
 */
function regions(base: readonly string[], next: readonly string[], side: 0 | 1): Region[] | undefined {
  const parts = diffArrays(base as string[], next as string[], { maxEditLength: MAX_EDIT_LENGTH });
  if (!parts) return undefined;
  const out: Region[] = [];
  let index = 0;
  let open: Region | undefined;
  for (const part of parts) {
    if (!part.added && !part.removed) {
      open = undefined;
      index += part.count ?? part.value.length;
      continue;
    }
    if (!open) {
      open = { start: index, end: index, lines: [], side };
      out.push(open);
    }
    if (part.removed) {
      index += part.count ?? part.value.length;
      open.end = index;
    } else open.lines.push(...part.value);
  }
  return out;
}
/** `base[start, end)` with a side's regions in it applied. */
function applied(base: readonly string[], start: number, end: number, list: readonly Region[]): string[] {
  const out: string[] = [];
  let at = start;
  for (const region of list) {
    out.push(...base.slice(at, region.start), ...region.lines);
    at = region.end;
  }
  out.push(...base.slice(at, end));
  return out;
}

/**
 * A three-way merge of lines: `ours` and `theirs` both start from `base`. Changes of one side apply as they are; where
 * both sides change the same lines, or lines next to each other, they must make the same change, or the merge
 * conflicts (undefined). Stricter than Git, which may merge changes on neighbouring lines: a doubt is a conflict.
 */
export function mergeLines(base: readonly string[], ours: readonly string[], theirs: readonly string[]): string[] | undefined {
  const mine = regions(base, ours, 0),
    yours = regions(base, theirs, 1);
  // A diff that gave up is a doubt, and a doubt is a conflict: the file counts as changed in full.
  if (!mine || !yours) return undefined;
  const all = [...mine, ...yours].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: string[] = [];
  let at = 0;
  for (let i = 0; i < all.length; ) {
    const group = [all[i]];
    let end = all[i].end;
    // Overlapping or touching regions are one group: an insertion right at another change's edge counts too.
    for (i++; i < all.length && all[i].start <= end; i++) {
      group.push(all[i]);
      end = Math.max(end, all[i].end);
    }
    const start = group[0].start;
    out.push(...base.slice(at, start));
    const ourGroup = group.filter((region) => region.side === 0);
    const theirGroup = group.filter((region) => region.side === 1);
    if (!ourGroup.length || !theirGroup.length) out.push(...applied(base, start, end, group));
    else {
      const a = applied(base, start, end, ourGroup);
      const b = applied(base, start, end, theirGroup);
      if (a.length !== b.length || a.some((line, k) => line !== b[k])) return undefined;
      out.push(...a);
    }
    at = end;
  }
  out.push(...base.slice(at));
  return out;
}
/** `mergeLines` over texts. */
export function mergeTexts(base: string, ours: string, theirs: string): string | undefined {
  return mergeLines(splitLines(base), splitLines(ours), splitLines(theirs))?.join('');
}

/** Git's default hunk-header context: the last line above the hunk that starts with a letter, `_` or `$`. */
function headerContext(lines: readonly string[], before: number): string {
  for (let i = Math.min(before, lines.length) - 1; i >= 0; i--) {
    const text = lines[i].replace(/\r?\n$/, '');
    if (/^[A-Za-z_$]/.test(text)) return text.slice(0, 80).trimEnd();
  }
  return '';
}

/**
 * A unified patch from `before` to `after`, in GitHub's shape: hunks only, three lines of context, the enclosing line in
 * each header. An empty string when the two are the same; undefined when the diff gives up (too many edits).
 */
export function unifiedPatch(before: string, after: string): string | undefined {
  if (before === after) return '';
  const result = structuredPatch('a', 'b', before, after, '', '', { context: 3, maxEditLength: MAX_EDIT_LENGTH });
  if (!result) return undefined;
  const oldLines = splitLines(before);
  return result.hunks
    .map((hunk) => {
      // A side with no lines names the line before the change, as Git writes it.
      const oldStart = hunk.oldLines === 0 ? hunk.oldStart - 1 : hunk.oldStart;
      const newStart = hunk.newLines === 0 ? hunk.newStart - 1 : hunk.newStart;
      const context = headerContext(oldLines, hunk.oldStart - 1);
      const header = `@@ -${oldStart},${hunk.oldLines} +${newStart},${hunk.newLines} @@${context ? ` ${context}` : ''}`;
      return [header, ...hunk.lines.map((line) => line.replace(/\r$/, ''))].join('\n');
    })
    .join('\n');
}

/** A unified patch the other way round: what takes the new side back to the old. */
export function reversePatch(patch: string): string {
  return patch
    .split('\n')
    .map((line) => {
      const header = /^@@ -(\d+(?:,\d+)?) \+(\d+(?:,\d+)?) @@(.*)$/.exec(line);
      if (header) return `@@ -${header[2]} +${header[1]} @@${header[3]}`;
      if (line.startsWith('+')) return `-${line.slice(1)}`;
      if (line.startsWith('-')) return `+${line.slice(1)}`;
      return line;
    })
    .join('\n');
}

/** Lines added and removed in a patch. */
function counts(patch: string): { additions: number; deletions: number } {
  let additions = 0,
    deletions = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) continue;
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { additions, deletions };
}

const statusOf = (status: string): InterdiffFile['status'] =>
  status === 'added' ? 'added' : status === 'removed' || status === 'deleted' ? 'deleted' : status === 'renamed' ? 'renamed' : 'modified';
const asFile = (entry: PatchEntry): InterdiffFile => ({
  path: entry.filename,
  ...(entry.previous_filename ? { previousPath: entry.previous_filename } : {}),
  status: statusOf(entry.status),
  additions: entry.additions,
  deletions: entry.deletions,
  ...(entry.patch !== undefined ? { patch: entry.patch } : {}),
});
/** A file whose changed lines can't be told: every hunk of it reads as changed. */
const unknown = (path: string): InterdiffFile => ({ path, status: 'modified', additions: 0, deletions: 0 });
const reversed = (entry: PatchEntry): InterdiffFile => {
  const status = statusOf(entry.status);
  return {
    path: entry.previous_filename ?? entry.filename,
    ...(entry.previous_filename ? { previousPath: entry.filename } : {}),
    status: status === 'added' ? 'deleted' : status === 'deleted' ? 'added' : status,
    additions: entry.deletions,
    deletions: entry.additions,
    ...(entry.patch !== undefined ? { patch: reversePatch(entry.patch) } : {}),
  };
};

/** What one path of the PR needs: an answer from the patches alone, or texts to read. */
export type RangeStep =
  | { kind: 'file'; file: InterdiffFile }
  | { kind: 'unknown'; path: string }
  /** The PR changed the file in both patches and the base did not: compare it at the baseline with the head. */
  | { kind: 'compare'; path: string }
  /** The base changed a file the PR's old patch changed: replay that change onto the new fork point. */
  | { kind: 'replay'; path: string; inAfter: boolean };

/**
 * Plans the comparison per path, from the three comparisons alone. A path the PR touches in neither patch drops out,
 * whatever the base did to it. A rename near a path the base also touched, or a rename both patches name differently,
 * makes it unclear: that path has no line details.
 */
export function planRange(input: RangeInput): RangeStep[] {
  const index = (list: readonly PatchEntry[]) => {
    const map = new Map<string, PatchEntry>();
    for (const entry of list) {
      map.set(entry.filename, entry);
      if (entry.previous_filename) map.set(entry.previous_filename, entry);
    }
    return map;
  };
  const before = index(input.before),
    after = index(input.after),
    upstream = index(input.upstream);
  const oldSet = new Set(input.before);
  const steps: RangeStep[] = [];
  const done = new Set<string>();
  // The paths in the order the PR lists them now, then the ones only the old patch had.
  for (const entry of [...input.after, ...input.before]) {
    if (done.has(entry.filename)) continue;
    // Every entry of either patch that shares a name with this one, through renames.
    const names = new Set<string>();
    const related = new Set<PatchEntry>();
    const take = (item: PatchEntry) => {
      if (related.has(item)) return;
      related.add(item);
      for (const name of [item.filename, item.previous_filename]) {
        if (!name || names.has(name)) continue;
        names.add(name);
        for (const map of [before, after]) {
          const found = map.get(name);
          if (found) take(found);
        }
      }
    };
    take(entry);
    for (const name of names) done.add(name);
    const olds = [...related].filter((item) => oldSet.has(item));
    const nows = [...related].filter((item) => !oldSet.has(item));
    const old = olds[0],
      now = nows[0];
    const headPath = now?.filename ?? old.previous_filename ?? old.filename;
    if (olds.length > 1 || nows.length > 1) {
      steps.push({ kind: 'unknown', path: headPath });
      continue;
    }
    const touchedUpstream = [...names].some((name) => upstream.has(name));
    const renamed = [...related].some((item) => !!item.previous_filename) || [...names].some((name) => !!upstream.get(name)?.previous_filename);
    if (renamed) {
      // A rename on one side alone, with nothing else near it, stands as that side says.
      if (!touchedUpstream && now && !old) steps.push({ kind: 'file', file: asFile(now) });
      else if (!touchedUpstream && old && !now) steps.push({ kind: 'file', file: reversed(old) });
      else if (!touchedUpstream && old && now && old.filename === now.filename && old.previous_filename === now.previous_filename && !!old.sha && old.sha === now.sha) continue;
      else steps.push({ kind: 'unknown', path: headPath });
      continue;
    }
    const path = entry.filename;
    if (!touchedUpstream) {
      // The file is the same at both fork points: at the baseline it is as the old patch left it.
      if (now && !old) steps.push({ kind: 'file', file: asFile(now) });
      else if (old && !now) steps.push({ kind: 'file', file: reversed(old) });
      else if (!old.sha || old.sha !== now.sha) steps.push({ kind: 'compare', path });
      continue;
    }
    // The base changed the file. Without the old patch, the PR's change then was none: at the baseline, replayed, it is
    // the file at the new fork point, so the change since is the PR's patch now.
    if (!old) steps.push({ kind: 'file', file: asFile(now) });
    else steps.push({ kind: 'replay', path, inAfter: !!now });
  }
  return steps;
}

const checked = (text: string | null): string | null => {
  if (text === null) return null;
  if (text.length > MAX_TEXT_CHARACTERS || text.includes('\u0000')) throw new UnreadableText('binary or too large');
  return text;
};
/** The comparison of one file from `before` (null: not there) to `after`, as an interdiff file; undefined for none. */
function compared(path: string, before: string | null, after: string | null): InterdiffFile | undefined {
  if (before === null && after === null) return undefined;
  const patch = unifiedPatch(before ?? '', after ?? '');
  if (patch === undefined) return unknown(path);
  if (patch === '' && (before === null) === (after === null)) return undefined;
  const status = before === null ? 'added' : after === null ? 'deleted' : 'modified';
  return { path, status, ...counts(patch), patch };
}

/** Files read at once, each one text at a time: GitHub's reads share one budget, and many at once trip its limits. */
const READS_AT_ONCE = 6;
/** `work` over `items`, a few at a time, in order. */
async function inTurn<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const at = next++;
      out[at] = await work(items[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, lane));
  return out;
}

/**
 * The PR's change since the review as interdiff files, in the head's lines (see the top of this file). `rewritten` when
 * the comparison needs more texts than `MAX_TEXT_FILES`.
 */
export async function rangeInterdiff(input: RangeInput, commits: RangeCommits, textAt: TextAt): Promise<InterdiffFile[] | 'rewritten'> {
  const steps = planRange(input);
  if (steps.filter((step) => step.kind === 'compare' || step.kind === 'replay').length > MAX_TEXT_FILES) return 'rewritten';
  const read = (commit: string, path: string) => textAt(commit, path).then(checked);
  const files = await inTurn(
    steps,
    async (step): Promise<InterdiffFile | undefined> => {
      if (step.kind === 'file') return step.file;
      if (step.kind === 'unknown') return unknown(step.path);
      try {
        if (step.kind === 'compare') {
          const then = await read(commits.baseline, step.path);
          const now = await read(commits.head, step.path);
          if ([then, now].some((side) => side !== null && side.length > MAX_REPLAY_CHARACTERS)) return unknown(step.path);
          return compared(step.path, then, now);
        }
        // One read at a time per file: with `READS_AT_ONCE` files at once, GitHub sees at most that many reads.
        const base = await read(commits.oldBase, step.path);
        const moved = await read(commits.newBase, step.path);
        const then = await read(commits.baseline, step.path);
        const now = step.inAfter ? await read(commits.head, step.path) : undefined;
        const head = now === undefined ? moved : now;
        if ([base, moved, then, head].some((side) => side !== null && side.length > MAX_REPLAY_CHARACTERS)) return unknown(step.path);
        // A file that is there on one side of the merge and not on another (added twice, or deleted on one side and
        // changed on the other) has no common lines to replay onto: unclear.
        if ((base === null) !== (moved === null) || (base === null) !== (then === null)) return unknown(step.path);
        const replayed = mergeTexts(base ?? '', moved ?? '', then ?? '');
        if (replayed === undefined) return unknown(step.path);
        return compared(step.path, replayed, head);
      } catch (error) {
        if (error instanceof UnreadableText) return unknown(step.path);
        throw error;
      }
    }
  );
  return files.filter((file): file is InterdiffFile => !!file);
}
