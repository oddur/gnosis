import type { SinceRemoved, SinceViewedLines } from './since-viewed';
import type { SinceReadRecord } from './since-read';

/**
 * "Changes since your review" (docs/since-your-review.md). When the reader comes back to a PR after a push, the code
 * that changed since their review is the baseline-to-head comparison of the branch (the interdiff). Pure and
 * renderer-safe: main reads the comparison (src/since-review-service.ts), the renderer keeps it
 * (lib/since-review-store.ts), and the diffs and the Explanation read it from there.
 *
 * The baseline is the commit of the reader's last submitted review on GitHub; without one, the head of the explanation
 * version they read last. Both ends are commits, so a comparison never changes once read. After a rebase, or a merge
 * from the base, the comparison is of the PR's own patch then and now (lib/since-review-rebase.ts), so the base's
 * changes drop out. When even that can't be told (the baseline commit is gone, the replay is unclear), the view falls
 * back to the section badges of "Since you read" (fail closed).
 */

/** Where "since your review" counts from. */
export type SinceReviewBaseline =
  /** The commit of the reader's last submitted review on GitHub, and when they submitted it. */
  | { kind: 'review'; sha: string; at: string }
  /** The head of the explanation version the reader read last. */
  | { kind: 'read'; sha: string };

/** The reader's latest submitted review of one PR, as queue signals give it (lib/queue-signals.ts `viewerReview`). */
export interface ReviewedCommit {
  headSha: string | null;
  submittedAt: string;
}

const SHA = /^[0-9a-f]{7,64}$/i;
export const isCommitSha = (value: unknown): value is string => typeof value === 'string' && SHA.test(value);

/**
 * The baseline for one PR at `head`: the commit of the reader's last submitted review, else the head of the version
 * they read last. Local work has no reviews: only the last read counts. None when the baseline would be the head
 * itself (nothing to compare), or no commit is known.
 */
export function chooseBaseline(input: {
  head: string;
  review?: ReviewedCommit;
  lastRead?: string;
  local?: boolean;
}): SinceReviewBaseline | undefined {
  const { head, review, lastRead } = input;
  if (!input.local && review && isCommitSha(review.headSha) && Number.isFinite(Date.parse(review.submittedAt)))
    return review.headSha === head ? undefined : { kind: 'review', sha: review.headSha, at: review.submittedAt };
  if (isCommitSha(lastRead) && lastRead !== head) return { kind: 'read', sha: lastRead };
  return undefined;
}

/**
 * The head of the version the reader read last, from the "Since you read" record (lib/since-read.ts): the version
 * opened last, unless that is the one at `head` already, opened in this visit; then the one opened before it.
 */
export function lastReadHead(record: SinceReadRecord | undefined, head: string): string | undefined {
  if (!record) return undefined;
  if (record.current.headSha && record.current.headSha !== head) return record.current.headSha;
  return record.previous?.headSha !== head ? record.previous?.headSha : undefined;
}

/** A stack's members, each with its own baseline: the reader's review of each PR. Stacks have no last-read fallback. */
export function stackBaselines(
  members: readonly { url: string; headSha: string }[],
  reviewOf: (url: string) => ReviewedCommit | undefined
): Map<string, SinceReviewBaseline> {
  const out = new Map<string, SinceReviewBaseline>();
  for (const member of members) {
    const baseline = chooseBaseline({ head: member.headSha, review: reviewOf(member.url) });
    if (baseline) out.set(member.url, baseline);
  }
  return out;
}

/** One file of the baseline-to-head comparison. `patch` is missing for a binary file or one too large to show. */
export interface InterdiffFile {
  path: string;
  previousPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  patch?: string;
}

/**
 * How the comparison was read when the PR's fork point moved since the review (lib/since-review-rebase.ts): `rebase`
 * when the baseline is no longer in the head's history, `merge` when the base was merged into the PR. Either way the
 * files hold the PR's own change since the review, without the base's changes.
 */
export type InterdiffRebase = 'rebase' | 'merge';

/** The comparison from the baseline to the head of one PR. */
export type Interdiff =
  | { kind: 'files'; url: string; from: string; to: string; files: InterdiffFile[]; rebased?: InterdiffRebase }
  /** The baseline is no longer an ancestor of the head (a force-push or rebase), or no longer exists. */
  | { kind: 'rewritten'; url: string; from: string; to: string };

/**
 * Whether a comparison of `from...to` keeps `from` in the head's history: GitHub's compare status is `ahead` or
 * `identical`, or the merge base is `from` itself. Anything else (diverged, behind, an unknown status) is a rewrite.
 */
export function baselineIsAncestor(compare: { status?: string; mergeBase?: string }, from: string): boolean {
  if (compare.mergeBase !== undefined) return compare.mergeBase.toLowerCase() === from.toLowerCase();
  return compare.status === 'ahead' || compare.status === 'identical';
}

/** A row of a parsed patch. */
export interface InterdiffRow {
  type: ' ' | '+' | '-';
  text: string;
}
/** A hunk of the comparison, with its lines on both sides. */
export interface InterdiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** The header's context after `@@ … @@`: the enclosing definition, as Git or GitHub name it. */
  context: string;
  rows: InterdiffRow[];
}

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** A GitHub-style patch as hunks. Lines before the first header, and `\ No newline` markers, are skipped. */
export function parseInterdiffPatch(patch: string | undefined): InterdiffHunk[] {
  const hunks: InterdiffHunk[] = [];
  if (!patch) return hunks;
  let current: InterdiffHunk | undefined;
  for (const line of patch.split('\n')) {
    const header = HEADER.exec(line);
    if (header) {
      current = {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        context: header[5].trim(),
        rows: [],
      };
      hunks.push(current);
      continue;
    }
    if (!current || line.startsWith('\\')) continue;
    const type = line[0];
    if (type === '+' || type === '-' || type === ' ') current.rows.push({ type, text: line.slice(1).replace(/\r$/, '') });
    // A blank line inside a hunk is a context line whose space was trimmed.
    else if (line === '') current.rows.push({ type: ' ', text: '' });
  }
  // A trailing blank line from the patch's final newline is not part of the last hunk.
  for (const hunk of hunks) {
    const expected = hunk.oldLines + hunk.newLines;
    const counted = () => hunk.rows.reduce((n, row) => n + (row.type === ' ' ? 2 : 1), 0);
    while (hunk.rows.length && counted() > expected && hunk.rows.at(-1)?.type === ' ' && hunk.rows.at(-1)?.text === '') hunk.rows.pop();
  }
  return hunks;
}

/**
 * The comparison as "since" lines in the head's line numbers, the shape the since-viewed markers read
 * (lib/since-viewed.ts): added and changed lines, and lines removed with nothing in their place.
 */
export function interdiffLines(hunks: readonly InterdiffHunk[]): SinceViewedLines {
  const changed = new Set<number>();
  const runs: [number, number][] = [];
  const removed: SinceRemoved[] = [];
  for (const hunk of hunks) {
    let line = hunk.newStart;
    let i = 0;
    const rows = hunk.rows;
    while (i < rows.length) {
      if (rows[i].type === ' ') {
        line++;
        i++;
        continue;
      }
      // One change block: its removed lines, then its added ones (in either order).
      const gone: string[] = [];
      const start = line;
      while (i < rows.length && rows[i].type !== ' ') {
        if (rows[i].type === '-') gone.push(rows[i].text);
        else {
          changed.add(line);
          line++;
        }
        i++;
      }
      if (line > start) runs.push([start, line - 1]);
      else if (gone.length) removed.push({ at: start, lines: gone });
    }
  }
  return { kind: 'lines', changed, runs, removed };
}

/** A file of the comparison, parsed once: its hunks and its lines. `too-large` when its patch is missing. */
export interface InterdiffFileView {
  file: InterdiffFile;
  hunks: InterdiffHunk[];
  lines: SinceViewedLines;
}
export function interdiffFileView(file: InterdiffFile): InterdiffFileView {
  // No patch: GitHub leaves it out for a binary file (0 lines either way) and one too large. Only a pure rename has
  // nothing to show; anything else changed in ways the lines can't tell (fail closed).
  const pureRename = file.status === 'renamed' && file.additions + file.deletions === 0;
  if (file.patch === undefined && !pureRename) return { file, hunks: [], lines: { kind: 'too-large' } };
  const hunks = parseInterdiffPatch(file.patch);
  return { file, hunks, lines: interdiffLines(hunks) };
}

const parsed = new WeakMap<InterdiffFile, InterdiffFileView>();
/** `interdiffFileView`, parsed once per file object: a comparison's files never change once read. */
export function interdiffViewOf(file: InterdiffFile): InterdiffFileView {
  let view = parsed.get(file);
  if (!view) parsed.set(file, (view = interdiffFileView(file)));
  return view;
}

/** The comparison's file for a path of the PR diff: by its path, else the path it was renamed from. */
export function interdiffFileFor(files: readonly InterdiffFile[], path: string, previousPath?: string): InterdiffFile | undefined {
  return files.find((file) => file.path === path) ?? (previousPath ? files.find((file) => file.path === previousPath) : undefined);
}

/**
 * Whether a hunk of the PR diff, whose new lines are `range` (first and last, inclusive), holds a change since the
 * review: a changed line inside it, or lines removed inside it or right below its last line. Unknown lines (too
 * large) count as changed: nothing folds that might hide a change (fail closed).
 */
export function hunkChangedSince(range: readonly [number, number], lines: SinceViewedLines): boolean {
  if (lines.kind !== 'lines') return true;
  const [first, last] = range;
  for (const [from, to] of lines.runs) if (from <= last && to >= first) return true;
  return lines.removed.some((run) => run.at >= first && run.at <= last + 1);
}

/** A run of consecutive unchanged hunks, folded into one bar: the index of the first, and how many. */
export interface FoldRun {
  start: number;
  count: number;
}
/** The runs of unchanged hunks, in order. `changed[i]` says whether hunk `i` changed since the review. */
export function unchangedRuns(changed: readonly boolean[]): FoldRun[] {
  const runs: FoldRun[] = [];
  changed.forEach((value, index) => {
    if (value) return;
    const last = runs.at(-1);
    if (last && last.start + last.count === index) last.count++;
    else runs.push({ start: index, count: 1 });
  });
  return runs;
}

/** The hunks of the comparison that touch a PR hunk's new lines `range`: what "Only what changed" shows for it. */
export function interdiffWithin(hunks: readonly InterdiffHunk[], range: readonly [number, number]): InterdiffHunk[] {
  // By the lines each hunk changes or removes, not its context: a change just past a PR hunk is not in it, and so is
  // outside unless another hunk holds it, the same rule as `hunkChangedSince` folds by.
  return hunks.filter((hunk) => hunkChangedSince(range, interdiffLines([hunk])));
}

/** The hunks of the comparison that touch none of the PR's hunks: changes back to the base, which the PR diff no longer shows. */
export function interdiffOutside(hunks: readonly InterdiffHunk[], ranges: readonly (readonly [number, number])[]): InterdiffHunk[] {
  return hunks.filter((hunk) => !ranges.some((range) => interdiffWithin([hunk], range).length));
}

/** Lines added and removed in some hunks of the comparison. */
export function interdiffCounts(hunks: readonly InterdiffHunk[]): { added: number; removed: number } {
  let added = 0,
    removed = 0;
  for (const hunk of hunks)
    for (const row of hunk.rows) {
      if (row.type === '+') added++;
      else if (row.type === '-') removed++;
    }
  return { added, removed };
}

/** A section of the explanation as the mapping reads it: its stable id and the code its hunks show. */
export interface SectionCode {
  id: string;
  title: string;
  hunks: readonly {
    /** The PR the hunk is from (a stack's member). */
    url: string;
    path: string;
    /** The hunk's new lines in the explanation's version, first and last. */
    range: readonly [number, number];
    /** The symbol the hunk shows, when the explanation names one. */
    label?: string;
  }[];
}

/**
 * How the explanation's line numbers relate to the comparison for a PR: `head` when it was written at the PR's head
 * (the comparison's new side), `baseline` when it was written at the baseline (its old side), and `other` when it is
 * at neither; then the new side is the nearest guess.
 */
export type SectionCoordinate = 'head' | 'baseline' | 'other';

/** What changed since the review in one section: the code-facts line and the hunks behind it. */
export interface SectionChanges {
  /** The PR (a stack's member) the changes are in: the first one, for a section that spans members. */
  url: string;
  files: string[];
  added: number;
  removed: number;
  /** Changed symbols: the explanation's labels for the hunks, else the comparison's hunk headers. */
  symbols: string[];
  /** Each file's comparison hunks in this section. */
  hunks: { url: string; path: string; hunk: InterdiffHunk }[];
  /** Files of the section that changed in ways that can't be shown (no patch): the card says so. */
  unknown?: string[];
}
export interface SectionMapping {
  sections: Map<string, SectionChanges>;
  /** Changes no section's code overlaps: "Not in any section". */
  uncovered: { url: string; path: string; hunk: InterdiffHunk }[];
}

/** How many lines a section's hunk and a change may be apart and still count as the same place (the diff's context). */
const SLACK = 3;
const overlaps = (a: readonly [number, number], b: readonly [number, number]) => a[0] <= b[1] + SLACK && b[0] <= a[1] + SLACK;
/** Short symbol text from a hunk header's context: `function flush(queue) {` → `flush`. */
export function contextSymbol(context: string): string | undefined {
  const text = context.trim();
  if (!text) return undefined;
  const named =
    /\b(?:function|def|fn|func|class|interface|struct|enum|trait|impl|type|module|const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(text) ??
    /([A-Za-z_$][\w$]*)\s*(?:=\s*(?:async\s*)?)?\(/.exec(text);
  return named?.[1];
}

/**
 * Maps the comparison's hunks onto the explanation's sections by file and line overlap. A change overlaps a section's
 * hunk in the explanation's own line numbers: the comparison's new side when the explanation is at the head, its old
 * side when it is at the baseline. A change that overlaps no section is uncovered.
 */
export function mapToSections(
  sections: readonly SectionCode[],
  interdiffs: ReadonlyMap<string, readonly InterdiffFileView[]>,
  coordinate: (url: string) => SectionCoordinate
): SectionMapping {
  const out = new Map<string, SectionChanges>();
  const uncovered: SectionMapping['uncovered'] = [];
  for (const [url, files] of interdiffs) {
    const side = coordinate(url);
    for (const view of files) {
      const { file } = view;
      for (const hunk of view.hunks) {
        const range: [number, number] =
          side === 'baseline'
            ? [hunk.oldStart, hunk.oldStart + Math.max(hunk.oldLines, 1) - 1]
            : [hunk.newStart, hunk.newStart + Math.max(hunk.newLines, 1) - 1];
        let matched = false;
        for (const section of sections) {
          const shown = section.hunks.filter(
            (code) => code.url === url && (code.path === file.path || code.path === file.previousPath) && overlaps(code.range, range)
          );
          if (!shown.length) continue;
          matched = true;
          const entry = out.get(section.id) ?? { url, files: [], added: 0, removed: 0, symbols: [], hunks: [] };
          if (!entry.files.includes(file.path)) entry.files.push(file.path);
          const counts = interdiffCounts([hunk]);
          entry.added += counts.added;
          entry.removed += counts.removed;
          const symbols = shown.flatMap((code) => (code.label ? [code.label] : []));
          const fromHeader = contextSymbol(hunk.context);
          for (const symbol of symbols.length ? symbols : fromHeader ? [fromHeader] : [])
            if (!entry.symbols.includes(symbol)) entry.symbols.push(symbol);
          entry.hunks.push({ url, path: file.path, hunk });
          out.set(section.id, entry);
        }
        if (!matched) uncovered.push({ url, path: file.path, hunk });
      }
      // A file whose patch is missing (binary, too large) has no lines to place: every section that shows the file
      // changed, with a note; it is uncovered only when no section shows it.
      if (!view.hunks.length && view.lines.kind === 'too-large') {
        const showing = sections.filter((section) => section.hunks.some((code) => code.url === url && (code.path === file.path || code.path === file.previousPath)));
        for (const section of showing) {
          const entry = out.get(section.id) ?? { url, files: [], added: 0, removed: 0, symbols: [], hunks: [] };
          if (!entry.files.includes(file.path)) entry.files.push(file.path);
          entry.unknown = [...new Set([...(entry.unknown ?? []), file.path])];
          out.set(section.id, entry);
        }
        if (!showing.length) uncovered.push({ url, path: file.path, hunk: { oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, context: '', rows: [] } });
      }
    }
  }
  return { sections: out, uncovered };
}

/** A section's code-facts line: "2 files · +12 −3 · flush, drain". */
export function factsLine(changes: Pick<SectionChanges, 'files' | 'added' | 'removed' | 'symbols' | 'unknown'>): string {
  const files = changes.files.length === 1 ? changes.files[0].slice(changes.files[0].lastIndexOf('/') + 1) : `${changes.files.length.toLocaleString()} files`;
  const parts = [files, `+${changes.added.toLocaleString()} −${changes.removed.toLocaleString()}`];
  // A file whose comparison has no patch (binary, or too large): it changed, but its lines are not known.
  if (changes.unknown?.length) parts.push(`${changes.unknown.map((path) => path.slice(path.lastIndexOf('/') + 1)).join(', ')}: ${NO_LINE_DETAILS}`);
  if (changes.symbols.length) parts.push(changes.symbols.slice(0, 3).join(', ') + (changes.symbols.length > 3 ? ` +${changes.symbols.length - 3}` : ''));
  return parts.join(' · ');
}

/**
 * The reader's state of "Changes since your review" for one PR or stack, saved in review state beside "Since you read"
 * (`sinceReviewKey`). What it holds is per comparison (`pair`: baseline and head), so a new push or a new review starts
 * afresh, but for `opened`, which says the reader has opened this explanation before.
 */
export interface SinceReviewRecord {
  /** The reader has opened an explanation of this subject before: return mode can show. */
  opened?: boolean;
  /** The comparison the fields below are for: `baseline..head`. */
  pair?: string;
  /** Changed sections the reader has read in this comparison, by stable id. */
  seen?: string[];
  /** Every change in this comparison is read: by reading each changed section, or "Mark changes as read". */
  read?: boolean;
  /** "Show the whole explanation": kept until the next push (the next head). */
  whole?: string;
}
export const sinceReviewKey = (subject: string) => `gnosis-since-review:${subject}`;
/** The pair key: one string per baseline set (a stack's baselines, sorted) and head set. */
export const comparisonPair = (pairs: readonly { from: string; to: string }[]) =>
  pairs.map((pair) => `${pair.from}..${pair.to}`).sort().join(',');

export function readSinceReviewRecord(value: unknown): SinceReviewRecord {
  if (!value || typeof value !== 'object') return {};
  const raw = value as Record<string, unknown>;
  return {
    ...(raw.opened === true ? { opened: true } : {}),
    ...(typeof raw.pair === 'string' ? { pair: raw.pair } : {}),
    ...(Array.isArray(raw.seen) ? { seen: raw.seen.filter((id): id is string => typeof id === 'string') } : {}),
    ...(raw.read === true ? { read: true } : {}),
    ...(typeof raw.whole === 'string' ? { whole: raw.whole } : {}),
  };
}

/** The record for `pair`: a record of another comparison keeps only `opened` and a `whole` for the same head. */
export function forPair(record: SinceReviewRecord, pair: string, head: string): SinceReviewRecord {
  if (record.pair === pair) return record;
  return { ...(record.opened ? { opened: true } : {}), pair, ...(record.whole === head ? { whole: head } : {}) };
}

/** The reader has read `ids` of the changed sections `changed`; once every one is read, the comparison is read. */
export function withSeenSections(record: SinceReviewRecord, ids: readonly string[], changed: readonly string[]): SinceReviewRecord {
  const seen = [...new Set([...(record.seen ?? []), ...ids])];
  const read = record.read || (changed.length > 0 && changed.every((id) => seen.includes(id)));
  return { ...record, seen, ...(read ? { read: true } : {}) };
}

/** "Mark changes as read": every change in this comparison is read. The review anchor itself stays. */
export const markChangesRead = (record: SinceReviewRecord): SinceReviewRecord => ({ ...record, read: true });

/** "Show the whole explanation", remembered until the next push. */
export const showWhole = (record: SinceReviewRecord, head: string): SinceReviewRecord => ({ ...record, whole: head });

/**
 * Whether the explanation opens in return mode: the reader opened it before (a first visit shows it all), there are
 * changes, they are not all read, and the reader did not ask for the whole explanation at this head.
 */
export function returnMode(input: { record: SinceReviewRecord; head: string; changes: boolean; firstVisit: boolean }): boolean {
  const { record, head } = input;
  return !input.firstVisit && input.changes && !record.read && record.whole !== head;
}

/** Changes defaults to "Changed since your review" on return: the same, but the Explanation's whole view is its own. */
export const changesFilterDefault = (input: { record: SinceReviewRecord; changes: boolean; firstVisit: boolean }) =>
  !input.firstVisit && input.changes && !input.record.read;

/**
 * The changed section `n` goes to from the section being read (`at`), or Shift+N back: the first changed one after it,
 * or the last before it. The direction is Shift's, not the key's case, so Caps Lock's N still goes forward.
 */
export function changedSectionStep(changed: readonly number[], at: number, back: boolean): number | undefined {
  return back ? [...changed].reverse().find((index) => index < at) : changed.find((index) => index > at);
}

/** A changed file whose comparison has no patch: Gnosis knows it changed, not which lines. */
export const NO_LINE_DETAILS = 'no line details';

/** The card's heading: what the changes count from. A stack's members all count from reviews. */
export const sinceHeading = (baselines: readonly Pick<SinceReviewBaseline, 'kind'>[]) =>
  baselines.length > 0 && baselines.every((one) => one.kind === 'read') ? 'Changes since you last read' : 'Changes since your review';

/** Beside the heading, the baseline itself: "Dec 18 · abc1234" for a review, "abc1234" for the version last read. */
export function baselineDetail(baseline: SinceReviewBaseline, now = Date.now()): string {
  const short = baseline.sha.slice(0, 7);
  if (baseline.kind === 'read') return short;
  const at = new Date(baseline.at);
  const sameYear = at.getFullYear() === new Date(now).getFullYear();
  const day = at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
  return `${day} · ${short}`;
}

/** The baseline in words, for a tooltip or a screen reader: "Since your review on Dec 18 (abc1234)". */
export function baselineLabel(baseline: SinceReviewBaseline, now = Date.now()): string {
  const short = baseline.sha.slice(0, 7);
  if (baseline.kind === 'read') return `Since you last read (${short})`;
  return `Since your review on ${baselineDetail(baseline, now).replace(` · ${short}`, '')} (${short})`;
}

/** A changed section's summary when the comparison alone does not show what the change is for (lib/since-review-summary.ts). */
export const CANT_TELL = 'Can’t tell what this change is for.';

/**
 * When a changed section counts as read: the reader reaches it as the reading section after they moved (scrolled,
 * pressed a key, jumped) in this explanation. The section the page opens on does not count until the reader leaves it
 * and comes back. A new `openKey` (another explanation, or the card arriving) starts again, moved or not.
 */
export function sectionReadTracker() {
  let key: string | undefined;
  let atOpen: string | undefined;
  let moved = false;
  return {
    /** The reader moved: a scroll, a key, a pointer, or a jump they chose. A jump the app makes (`program`) is not. */
    moved(source: 'user' | 'program' = 'user') {
      if (source === 'user') moved = true;
    },
    /** The reading section is now `id` under `openKey`: the section to mark read, if any. */
    reach(openKey: string, id: string | undefined): string | undefined {
      if (openKey !== key) {
        key = openKey;
        atOpen = id;
        moved = false;
        return undefined;
      }
      if (!moved) return undefined;
      const read = id && id !== atOpen ? id : undefined;
      atOpen = undefined;
      return read;
    },
  };
}

/** The new-line ranges of a PR file's hunks, from its patch. */
export function patchRanges(patch: string | undefined): [number, number][] {
  return parseInterdiffPatch(patch).map((hunk) => [hunk.newStart, hunk.newStart + Math.max(hunk.newLines, 1) - 1]);
}

/**
 * The comparison's changes that none of the PR file's hunks touch, against all of the file's hunks: an Explanation
 * topic shows some of them, and a change another section shows is not outside the diff. Unknown hunks (`undefined`)
 * claim nothing.
 */
export function outsideOfFile(hunks: readonly InterdiffHunk[], fileRanges: readonly (readonly [number, number])[] | undefined): InterdiffHunk[] {
  return fileRanges ? interdiffOutside(hunks, fileRanges) : [];
}

/**
 * A PR's comparison files split by the PR's own files now (`own`, paths and old paths; undefined until they load):
 * those still in the PR diff, and those no longer in it, whose changes since the review undid the PR's (reverted).
 */
export function splitComparisonFiles(files: readonly InterdiffFile[], own: ReadonlySet<string> | undefined): { files: InterdiffFile[]; reverted: InterdiffFile[] } {
  if (!own) return { files: [...files], reverted: [] };
  const inPr = (file: InterdiffFile) => own.has(file.path) || (!!file.previousPath && own.has(file.previousPath));
  return { files: files.filter(inPr), reverted: files.filter((file) => !inPr(file)) };
}

/**
 * Changes' "Changed since your review" default, taken once the comparison has arrived (some member has files, or a
 * change is known) and again when the comparison changes (`pair`: a push or a review). Before that, the previous
 * value stands.
 */
export function filterDefaultFor(
  previous: { pair: string; value: boolean } | undefined,
  input: { pair: string; ready: boolean; record: SinceReviewRecord; changes: boolean }
): { pair: string; value: boolean } | undefined {
  if (previous?.pair === input.pair) return previous;
  if (!input.ready) return undefined;
  return { pair: input.pair, value: changesFilterDefault({ record: input.record, changes: input.changes, firstVisit: false }) };
}

/**
 * The record writer for one subject: each change builds on the latest record written here (not on saved state, which
 * may lag behind a save in flight), `opened` is never lost, and saves go out one at a time in order.
 */
export function createRecordWriter(read: () => SinceReviewRecord, write: (record: SinceReviewRecord) => Promise<unknown>) {
  let latest: SinceReviewRecord | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  return {
    update(change: (record: SinceReviewRecord) => SinceReviewRecord): SinceReviewRecord {
      const base = latest ?? read();
      const next = change(base);
      latest = base.opened || next.opened ? { ...next, opened: true } : next;
      const value = latest;
      queue = queue.then(() => write(value)).catch(() => undefined);
      return value;
    },
    /** Saves in flight, for tests and quit. */
    settled: () => queue,
  };
}

/**
 * The reverted files to list: comparison files the PR diff no longer has (`splitComparisonFiles`) that the PR changed
 * at the baseline (`atBaseline`, its file paths then). A file a merge from the base brought in was never the PR's, so
 * it is not listed. Without the baseline's file list, nothing is (fail closed).
 */
export function revertedFiles(candidates: readonly InterdiffFile[], atBaseline: ReadonlySet<string> | undefined): InterdiffFile[] {
  if (!atBaseline) return [];
  return candidates.filter((file) => atBaseline.has(file.path) || (!!file.previousPath && atBaseline.has(file.previousPath)));
}
