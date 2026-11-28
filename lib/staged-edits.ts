import { applyPatch, diffArrays, structuredPatch } from 'diff';
import type { SuggestionDiffRow } from './suggestions';

/**
 * Quick edits (#405, phase 6): what main and the renderer share. Pure. An edit is the whole text of one file you
 * changed in Gnosis's editor, staged on this computer against the PR head it was made on; nothing is pushed until the
 * confirmation commits it, with any suggestions, through src/pr-commit-service.ts. The store is src/staged-edit-store.ts.
 */

/** One staged edit. */
export interface StagedEdit {
  path: string;
  /** The PR head the edit was made on: `base` is the file at that commit. */
  headSha: string;
  /** The file's text at `headSha`, exactly. */
  base: string;
  /** Your text. Never equal to `base`: an edit that changes nothing is not staged. */
  text: string;
  savedAt: number;
  /**
   * The PR's head moved and this file changed in it: your text is kept, and it commits only after you re-apply it to
   * the new version (#405, open question 5). An edit whose file is unchanged in the new head moves to it instead.
   */
  stale?: true;
}

export interface StagedEditOpenRequest {
  prUrl: string;
  path: string;
  /** The head the reader is looking at. Main refuses to open the editor on any other. */
  headSha: string;
}
export interface StagedEditOpened {
  headSha: string;
  /** The file at `headSha`. */
  base: string;
  /** What the editor starts with: your staged text, your stale edit re-applied, or the file itself. */
  text: string;
  /** A stale edit was there: whether it re-applied cleanly to the new version, and your earlier text. */
  reapplied?: boolean;
  previous?: string;
}
export interface StagedEditSaveRequest extends StagedEditOpenRequest {
  text: string;
}
export interface StagedEditListRequest {
  prUrl: string;
  /** The head the reader is looking at: edits made on another head are checked against it (`carryEdit`). */
  headSha?: string;
}
export interface StagedEditDiscardRequest {
  prUrl: string;
  /** Without paths, every edit on the PR. */
  paths?: string[];
}

export const STAGED_EDIT_STALE = 'The file changed. Re-apply your edit.';
/** The most files one PR holds staged edits for. */
export const STAGED_EDIT_LIMIT = 20;

/** Paths Gnosis writes: relative, without `.`, `..` or empty parts. The commit service checks the same rule. */
export function editablePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 4096 &&
    !path.startsWith('/') &&
    !/[\0\r\n]/.test(path) &&
    !path.split('/').some((part) => part === '..' || part === '.' || part === '')
  );
}
const sha = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(value);

export function validateStagedEditOpen(req: unknown): asserts req is StagedEditOpenRequest {
  const r = req as Partial<StagedEditOpenRequest> | null;
  if (!r || typeof r !== 'object' || typeof r.prUrl !== 'string') throw new Error('Choose a pull request.');
  if (!editablePath(r.path)) throw new Error('Gnosis can’t edit a file on this path.');
  if (!sha(r.headSha)) throw new Error('The PR’s head commit is missing. Refresh Changes and try again.');
}
export function validateStagedEditSave(req: unknown): asserts req is StagedEditSaveRequest {
  validateStagedEditOpen(req);
  const text = (req as Partial<StagedEditSaveRequest>).text;
  // UTF-16 length bounds the UTF-8 size from below; main checks the bytes.
  if (typeof text !== 'string' || text.length > 1024 * 1024) throw new Error('The edited file is larger than 1 MB.');
  if (text.includes('\0')) throw new Error('The edited text holds a NUL character, so it would be a binary file.');
}
export function validateStagedEditList(req: unknown): asserts req is StagedEditListRequest {
  const r = req as Partial<StagedEditListRequest> | null;
  if (!r || typeof r !== 'object' || typeof r.prUrl !== 'string') throw new Error('Choose a pull request.');
  if (r.headSha !== undefined && !sha(r.headSha)) throw new Error('The PR’s head commit is not valid.');
}
export function validateStagedEditDiscard(req: unknown): asserts req is StagedEditDiscardRequest {
  const r = req as Partial<StagedEditDiscardRequest> | null;
  if (!r || typeof r !== 'object' || typeof r.prUrl !== 'string') throw new Error('Choose a pull request.');
  if (r.paths !== undefined && (!Array.isArray(r.paths) || !r.paths.every(editablePath)))
    throw new Error('Choose the edits to discard.');
}

/** A saved edit as this build reads it, or undefined: a malformed one is never shown or committed. */
export function readStagedEdit(value: unknown): StagedEdit | undefined {
  const v = value as Partial<StagedEdit> | null;
  if (!v || typeof v !== 'object') return undefined;
  if (!editablePath(v.path) || !sha(v.headSha) || typeof v.base !== 'string' || typeof v.text !== 'string')
    return undefined;
  if (typeof v.savedAt !== 'number' || v.text === v.base) return undefined;
  return {
    path: v.path,
    headSha: v.headSha,
    base: v.base,
    text: v.text,
    savedAt: v.savedAt,
    ...(v.stale ? { stale: true as const } : {}),
  };
}

/**
 * The head-moved rule (#405, open question 5). `textAtHead` is the file at the new head, undefined when it is gone or
 * can't be edited there. Unchanged: the edit moves to the new head as it is, since it would commit the same change.
 * Changed: the text is kept and marked stale, pinned to the head it was made on, until you re-apply it.
 */
export function carryEdit(edit: StagedEdit, head: string, textAtHead: string | undefined): StagedEdit {
  if (edit.headSha === head && !edit.stale) return edit;
  if (textAtHead !== undefined && textAtHead === edit.base) {
    const moved = { ...edit, headSha: head };
    delete moved.stale;
    return moved;
  }
  return { ...edit, stale: true };
}

/**
 * Your stale edit re-applied to the file's new text: the change you made (from `base` to `text`), patched onto
 * `current` with no fuzz, so it lands only where the lines around it still read the same. Undefined when it doesn't.
 * You still see and save the result in the editor; nothing is staged by this alone.
 */
export function reapplyEdit(edit: Pick<StagedEdit, 'base' | 'text'>, current: string): string | undefined {
  const patch = structuredPatch('a', 'b', edit.base, edit.text, undefined, undefined, { context: 3 });
  const result = applyPatch(current, patch, { fuzzFactor: 0 });
  return result === false ? undefined : result;
}

/**
 * What the editor opens with, at `head` whose file is `base`. Your edit opens as it is only when it was made on this
 * very head and isn't stale. An edit on any other head, whether marked stale or left as it was because its file
 * couldn't be read, is re-applied to `base` (or not, and says so): its old text never opens as if it were based on
 * the new head, where saving it would revert the PR's newer changes.
 */
export function openedEdit(staged: StagedEdit | undefined, head: string, base: string): StagedEditOpened {
  if (!staged) return { headSha: head, base, text: base };
  if (!staged.stale && staged.headSha === head) return { headSha: head, base, text: staged.text };
  const reapplied = reapplyEdit(staged, base);
  return { headSha: head, base, text: reapplied ?? base, reapplied: reapplied !== undefined, previous: staged.text };
}

interface Line {
  content: string;
  ending: string;
}
function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  const pattern = /([^\n]*?)(\r?\n|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) && match[0] !== '') {
    lines.push({ content: match[1], ending: match[2] });
    if (!match[2]) break;
  }
  return lines;
}

/**
 * Your edited text in the file's own format. An editor may hand back `\n` for a file with `\r\n` lines, or drop its
 * byte order mark: every line you left alone keeps its original ending, lines you added take the file's usual one,
 * and the byte order mark stays. So the commit changes only the lines you changed.
 */
export function preserveFormat(base: string, edited: string): string {
  const BOM = '\uFEFF';
  const bom = base.startsWith(BOM);
  const before = splitLines(bom ? base.slice(1) : base);
  const after = splitLines(edited.startsWith(BOM) ? edited.slice(1) : edited);
  const crlf = before.filter((line) => line.ending === '\r\n').length;
  const lf = before.filter((line) => line.ending === '\n').length;
  const usual = crlf > lf ? '\r\n' : '\n';
  const out: Line[] = [];
  let a = 0,
    b = 0;
  for (const change of diffArrays(
    before.map((line) => line.content),
    after.map((line) => line.content)
  )) {
    for (let i = 0; i < change.value.length; i++) {
      if (change.removed) {
        a++;
        continue;
      }
      if (change.added) {
        out.push({ content: after[b].content, ending: after[b].ending ? usual : '' });
        b++;
        continue;
      }
      // Kept: its own ending, or none when it ends your text without one (you deleted the final newline). The last
      // line of the file gains one when you added lines after it.
      out.push({ content: before[a].content, ending: after[b].ending ? before[a].ending || usual : '' });
      a++;
      b++;
    }
  }
  // A line that gained lines after it needs an ending.
  for (let i = 0; i < out.length - 1; i++) if (!out[i].ending) out[i].ending = usual;
  return (bom ? BOM : '') + out.map((line) => line.content + line.ending).join('');
}

/** One hunk of an edit's diff, as the confirmation and the file show it. */
export interface EditDiffHunk {
  /** First line of the hunk in the file before and after the edit. */
  oldStart: number;
  newStart: number;
  rows: SuggestionDiffRow[];
}
export interface EditDiff {
  hunks: EditDiffHunk[];
  added: number;
  removed: number;
  /**
   * Byte changes the rows can't show: the final newline, line endings, the byte order mark. Shown beside the rows, so
   * nothing commits that the staged view and the confirmation didn't say.
   */
  notes: string[];
}
/** A change editDiff can neither show nor name. The commit service never commits one. */
export const EDIT_UNSHOWN = 'Changes bytes the diff can’t show.';

/**
 * The lines an edit changes, with `context` unchanged lines around each run, as small hunks. Rows use the suggestion
 * diff's shape (components/SuggestionDiff.tsx `DiffRows`): context and removed rows carry the old line number, added
 * rows the new one.
 */
export function editDiff(base: string, text: string, context = 3): EditDiff {
  const rawBefore = splitLines(base.replace(/^\uFEFF/, ''));
  const rawAfter = splitLines(text.replace(/^\uFEFF/, ''));
  const strip = (lines: Line[]) => lines.map((line) => line.content.replace(/\r$/, ''));
  let endings = false;
  const rows: (SuggestionDiffRow & { oldLine: number; newLine: number })[] = [];
  let before = 1,
    after = 1,
    added = 0,
    removed = 0;
  for (const change of diffArrays(strip(rawBefore), strip(rawAfter))) {
    for (const line of change.value) {
      if (change.removed) {
        rows.push({ kind: 'removed', text: line, line: before, oldLine: before++, newLine: after });
        removed++;
      } else if (change.added) {
        rows.push({ kind: 'added', text: line, line: after, oldLine: before, newLine: after++ });
        added++;
      } else {
        // The same line to the eye: its bytes may still differ (CRLF for LF, a stray CR).
        const was = rawBefore[before - 1],
          now = rawAfter[after - 1];
        if (was.content !== now.content || (was.ending && now.ending && was.ending !== now.ending)) endings = true;
        rows.push({ kind: 'context', text: line, line: before, oldLine: before++, newLine: after++ });
      }
    }
  }
  const hunks: EditDiffHunk[] = [];
  let current: { from: number; to: number } | undefined;
  const ranges: { from: number; to: number }[] = [];
  rows.forEach((row, index) => {
    if (row.kind === 'context') return;
    const from = Math.max(0, index - context),
      to = Math.min(rows.length - 1, index + context);
    if (current && from <= current.to + 1) current.to = Math.max(current.to, to);
    else {
      current = { from, to };
      ranges.push(current);
    }
  });
  for (const range of ranges) {
    const slice = rows.slice(range.from, range.to + 1);
    const first = slice[0];
    hunks.push({
      oldStart: first.oldLine,
      newStart: first.newLine,
      rows: slice.map(({ kind, text: line, line: n }) => ({ kind, text: line, line: n })),
    });
  }
  const notes: string[] = [];
  const bom = (value: string) => value.startsWith('\uFEFF');
  if (bom(base) !== bom(text)) notes.push(bom(text) ? 'Adds a byte order mark.' : 'Removes the byte order mark.');
  const finalNewline = (value: string) => value.endsWith('\n');
  if (base.replace(/^\uFEFF/, '') && text.replace(/^\uFEFF/, '') && finalNewline(base) !== finalNewline(text))
    notes.push(finalNewline(text) ? 'Adds a final newline.' : 'Removes the final newline.');
  if (endings) notes.push('Changes line endings.');
  if (base !== text && !hunks.length && !notes.length) notes.push(EDIT_UNSHOWN);
  return { hunks, added, removed, notes };
}

/** "Edits in 3 files". */
export function editsSummary(count: number) {
  return count === 1 ? 'Edit in 1 file' : `Edits in ${count} files`;
}

/** GitHub's web editor's default: "Update queue.ts" for one file, "Update 3 files" for several. */
export function editCommitHeadline(paths: readonly string[]) {
  if (paths.length === 1) return `Update ${paths[0].slice(paths[0].lastIndexOf('/') + 1)}`;
  return `Update ${paths.length} files`;
}
