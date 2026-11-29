import { diffArrays } from 'diff';
import { DRAFTED_SUGGESTION_CLOSE, DRAFTED_SUGGESTION_OPEN } from './chat-context';
import { parseChatSelection } from './chat-selection';

/**
 * GitHub suggestions (#405): ```suggestion blocks in a review comment, the lines they replace, and applying them to a
 * file. Pure: no React, no GitHub. Line numbers are 1-based and ranges inclusive, as GitHub's `startLine`..`line`.
 *
 * - Reading: `parseSuggestions` finds the blocks in a comment body; `suggestionDiff` is the small diff they render as.
 * - Writing: `suggestionBody` builds a block from the lines a comment is on; `suggestionRangeProblem` says why a range
 *   cannot take one.
 * - The lines a suggestion replaces: `hunkTargetLines` reads them from a thread's saved hunk, and fails closed.
 * - Applying: `applySuggestions` replaces line ranges in a file's text, keeping its line endings and final newline.
 */

/** One suggestion block in a comment body. */
export interface SuggestionBlock {
  /** The replacement lines. Empty: the suggestion deletes the lines it is on. */
  lines: string[];
  /** The opening fence, such as ``` or ````. */
  fence: string;
  /** The body's lines (0-based) of the opening fence and of the closing one; `end` is the last line when unclosed. */
  start: number;
  end: number;
  /** Whether a closing fence ends it. An unclosed block runs to the end of the body, as in CommonMark. */
  closed: boolean;
}

// A tilde fence's info string may hold anything; a backtick fence's may not hold a backtick (CommonMark).
const TILDE_OPENING = /^ {0,3}(~{3,})[ \t]*(\S*).*$/;
const BACKTICK_OPENING = /^ {0,3}(`{3,})[ \t]*([^\s`]*)[^`]*$/;

/**
 * The suggestion blocks of a comment body, in order, as GitHub-flavoured Markdown parses them: a fence of three or more
 * backticks (or tildes) whose info string is `suggestion`, closed by a fence of the same character at least as long.
 * Other fenced blocks are skipped whole, so a suggestion shown inside a longer ```` fence is not one. The info string
 * must be `suggestion` exactly, as the renderer's `language-suggestion` class is.
 */
export function parseSuggestions(body: string): SuggestionBlock[] {
  const lines = body.split(/\r?\n/);
  const blocks: SuggestionBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = TILDE_OPENING.exec(lines[i]) ?? BACKTICK_OPENING.exec(lines[i]);
    if (!open) continue;
    const fence = open[1];
    const info = open[2];
    const closing = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`);
    let end = i + 1;
    while (end < lines.length && !closing.test(lines[end])) end++;
    const closed = end < lines.length;
    if (info === 'suggestion') {
      // A fence's content is unindented by as much as the opening fence was indented.
      const indent = /^ */.exec(lines[i])?.[0].length ?? 0;
      const content = lines.slice(i + 1, end).map((line) => line.replace(new RegExp(`^ {0,${indent}}`), ''));
      // An unclosed block runs to the end: a body that ends in a newline has no line after it.
      if (!closed && content.length && content[content.length - 1] === '') content.pop();
      blocks.push({ lines: content, fence, start: i, end: closed ? end : lines.length - 1, closed });
    }
    i = end;
  }
  return blocks;
}

export const hasSuggestion = (body: string) => parseSuggestions(body).length > 0;

/** A fence longer than any run of backticks that starts a line of `lines`, so the block cannot close early. */
export function suggestionFence(lines: readonly string[]) {
  const longest = Math.max(0, ...lines.map((line) => /^ {0,3}(`+)/.exec(line)?.[1].length ?? 0));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** A suggestion block that replaces the comment's lines with `lines`: unchanged, as the composer starts it. */
export function suggestionBody(lines: readonly string[]) {
  const fence = suggestionFence(lines);
  return `${fence}suggestion\n${lines.map((line) => `${line}\n`).join('')}${fence}`;
}

/** Where a suggestion goes: the lines `startLine`..`line` of one side. */
export interface SuggestionRange {
  line: number;
  startLine?: number;
  side: 'LEFT' | 'RIGHT';
  /** The selection's other end, when it is on another side. */
  startSide?: 'LEFT' | 'RIGHT';
}

/**
 * Why a range cannot take a suggestion, or undefined when it can: GitHub applies suggestions to the new (RIGHT) side
 * only, to lines in the PR's current diff (`lines`, as lib/diff-lines.ts `parsePatchValidLines` reads them), in one
 * contiguous range. The server's check is `validSuggestionRange` in src/review-write-service.ts.
 */
export function suggestionRangeProblem(range: SuggestionRange, lines: ReadonlySet<string> | undefined): string | undefined {
  if (range.side !== 'RIGHT' || (range.startSide && range.startSide !== 'RIGHT'))
    return 'Suggestions replace new lines. Select lines on the new side.';
  const start = range.startLine ?? range.line;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(range.line) || start < 1 || start > range.line)
    return 'Select one range of new lines.';
  if (!lines) return 'This file’s diff isn’t available, so the lines can’t be checked.';
  for (let n = start; n <= range.line; n++)
    if (!lines.has(`${n}:RIGHT`)) return 'These lines are outside the current diff. Select lines in a changed section.';
  return undefined;
}

/**
 * The new-side lines `startLine`..`line` as a thread's saved hunk (a review comment's `diffHunk`) shows them, or
 * undefined when the hunk cannot vouch for them. GitHub saves the hunk up to the commented line, so its last row must be
 * that line, on the new side; that also proves the hunk header's numbering. Line numbers are the comment's original
 * ones (`originalStartLine`, `originalLine`): the hunk is from the commit the comment was written on.
 */
export function hunkTargetLines(diffHunk: string | undefined, startLine: number, line: number): string[] | undefined {
  if (!diffHunk || !Number.isSafeInteger(line) || !Number.isSafeInteger(startLine) || startLine < 1 || startLine > line)
    return undefined;
  const rows = diffHunk.split('\n');
  const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rows[0] ?? '');
  if (!header) return undefined;
  let next = Number(header[1]);
  const shown = new Map<number, string>();
  let last: { line: number; side: 'new' | 'old' } | undefined;
  for (const row of rows.slice(1)) {
    if (row.startsWith('\\')) continue;
    if (row.startsWith('@@')) return undefined;
    const text = row.slice(1).replace(/\r$/, '');
    if (row[0] === '-') last = { line: next, side: 'old' };
    else if (row[0] === '+' || row[0] === ' ') {
      shown.set(next, text);
      last = { line: next, side: 'new' };
      next++;
    } else if (row === '') continue;
    else return undefined;
  }
  if (!last || last.side !== 'new' || last.line !== line) return undefined;
  const target: string[] = [];
  for (let n = startLine; n <= line; n++) {
    const text = shown.get(n);
    if (text === undefined) return undefined;
    target.push(text);
  }
  return target;
}

/** A row of a suggestion's diff: a target line it keeps, removes, or a line it adds, with its line number. */
export interface SuggestionDiffRow {
  kind: 'context' | 'removed' | 'added';
  text: string;
  /** The line's number in the file before (context, removed) or after (added) the suggestion. */
  line: number;
}

/**
 * The small diff a suggestion renders as: the target lines it removes, the lines it adds, and the lines it keeps
 * between them. `startLine` numbers the rows. Trailing carriage returns are ignored on both sides.
 */
export function suggestionDiff(target: readonly string[], replacement: readonly string[], startLine = 1): SuggestionDiffRow[] {
  const strip = (lines: readonly string[]) => lines.map((line) => line.replace(/\r$/, ''));
  const rows: SuggestionDiffRow[] = [];
  let before = startLine,
    after = startLine;
  for (const change of diffArrays(strip(target), strip(replacement))) {
    for (const text of change.value) {
      if (change.removed) rows.push({ kind: 'removed', text, line: before++ });
      else if (change.added) rows.push({ kind: 'added', text, line: after++ });
      else {
        rows.push({ kind: 'context', text, line: before++ });
        after++;
      }
    }
  }
  return rows;
}

/** One replacement for `applySuggestions`: lines `startLine`..`line` of the file become `lines`. */
export interface SuggestionEdit {
  startLine: number;
  line: number;
  lines: readonly string[];
  /**
   * The text the suggestion was written against. When given, the file's lines must still read so (line endings aside),
   * or nothing is applied: a suggestion never lands on lines that changed under it.
   */
  expected?: readonly string[];
}

export type ApplySuggestionsResult =
  | { ok: true; text: string }
  | {
      ok: false;
      reason: 'invalid' | 'out-of-range' | 'overlap' | 'changed';
      /** The edits (indexes into the input) that caused it. */
      edits: number[];
      message: string;
    };

/**
 * `fileText` with each edit's lines replaced, bottom-up, so earlier edits keep their line numbers. All or nothing: an
 * edit outside the file, two edits that overlap, or one whose lines no longer match `expected` refuses the whole set.
 * The file keeps its line endings: replaced lines take the ending of the line they replace (or of the file's first line
 * ending, for added lines past it), and the file's final newline, or its lack of one, stays as it was.
 */
export function applySuggestions(fileText: string, edits: readonly SuggestionEdit[]): ApplySuggestionsResult {
  // Each line with its ending (\n or \r\n, as Git counts lines); the last has none when the file does not end in one.
  const lines: { text: string; end: string }[] = [];
  for (let at = 0; at < fileText.length; ) {
    const newline = fileText.indexOf('\n', at);
    if (newline < 0) {
      lines.push({ text: fileText.slice(at), end: '' });
      break;
    }
    const crlf = newline > at && fileText[newline - 1] === '\r';
    lines.push({ text: fileText.slice(at, crlf ? newline - 1 : newline), end: crlf ? '\r\n' : '\n' });
    at = newline + 1;
  }
  const finalNewline = lines.length > 0 && lines[lines.length - 1].end !== '';
  const defaultEnd = lines.find((line) => line.end)?.end ?? '\n';
  const order = edits.map((edit, index) => ({ edit, index }));
  for (const { edit, index } of order)
    if (!Number.isSafeInteger(edit.startLine) || !Number.isSafeInteger(edit.line) || edit.startLine < 1 || edit.startLine > edit.line)
      return { ok: false, reason: 'invalid', edits: [index], message: 'A suggestion has no valid line range.' };
  for (const { edit, index } of order)
    if (edit.line > lines.length)
      return { ok: false, reason: 'out-of-range', edits: [index], message: 'A suggestion is on lines past the end of the file.' };
  order.sort((a, b) => a.edit.startLine - b.edit.startLine || a.edit.line - b.edit.line);
  for (let i = 1; i < order.length; i++)
    if (order[i].edit.startLine <= order[i - 1].edit.line)
      return {
        ok: false,
        reason: 'overlap',
        edits: [order[i - 1].index, order[i].index],
        message: 'Two suggestions change the same lines. Apply one of them.',
      };
  for (const { edit, index } of order) {
    if (!edit.expected) continue;
    const current = lines.slice(edit.startLine - 1, edit.line).map((line) => line.text);
    const expected = edit.expected.map((line) => line.replace(/\r$/, ''));
    if (current.length !== expected.length || current.some((line, i) => line !== expected[i]))
      return { ok: false, reason: 'changed', edits: [index], message: 'The lines changed since the suggestion was written.' };
  }
  for (const { edit } of order.reverse()) {
    const replaced = lines.slice(edit.startLine - 1, edit.line);
    const next = edit.lines.map((text, i) => ({
      text: text.replace(/\r$/, ''),
      end: replaced[Math.min(i, replaced.length - 1)].end || defaultEnd,
    }));
    lines.splice(edit.startLine - 1, edit.line - edit.startLine + 1, ...next);
  }
  if (lines.length) {
    const last = lines[lines.length - 1];
    if (!finalNewline) last.end = '';
    else if (!last.end) last.end = defaultEnd;
  }
  return { ok: true, text: lines.map((line) => line.text + line.end).join('') };
}

/**
 * What a comment composer knows about the lines it is attached to (#405): the lines themselves, which a suggestion
 * starts from and its preview diffs against, or why those lines cannot take a suggestion.
 */
export type SuggestionSource = { lines: readonly string[]; problem?: undefined } | { lines?: undefined; problem: string };

/**
 * `text` with a suggestion block of `lines` added: at `at` (a cursor or selection start, replacing up to `end`), or at
 * the end. `caret` is inside the block, at the end of its last line, so typing edits the suggestion.
 */
export function insertSuggestion(text: string, lines: readonly string[], at = text.length, end = at) {
  const before = text.slice(0, at),
    after = text.slice(end);
  const lead = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const block = suggestionBody(lines);
  const trail = after.startsWith('\n') ? '' : '\n';
  const fence = suggestionFence(lines);
  // The caret sits at the end of the block's last line (for an empty block, at the start of the closing fence).
  const inserted = lead + block + trail;
  const caret = before.length + lead.length + block.length - fence.length - (lines.length ? 1 : 0);
  return { text: before + inserted + after, inserted, caret, start: before.length };
}

type ThreadSide = 'LEFT' | 'RIGHT';
/**
 * The lines a GitHub thread's suggestion replaces, from the comment's saved hunk at the commit it was written on, or
 * undefined when they are not certain: a thread on old lines, a range that starts on the other side, or a comment
 * without its original lines (an older saved discussion, or one still sending).
 */
export function threadSuggestionTarget(
  thread: { diffSide: ThreadSide; startDiffSide?: ThreadSide | null },
  comment: { diffHunk?: string; originalLine?: number | null; originalStartLine?: number | null }
): string[] | undefined {
  if (thread.diffSide !== 'RIGHT' || !comment.originalLine) return undefined;
  if (comment.originalStartLine != null && comment.originalStartLine !== comment.originalLine && thread.startDiffSide !== 'RIGHT')
    return undefined;
  return hunkTargetLines(comment.diffHunk, comment.originalStartLine ?? comment.originalLine, comment.originalLine);
}

/**
 * The lines a draft comment's suggestion replaces: the new-side lines Changes saved with it (`targetLines`), or, for a
 * single line, its `codeSnippet` when that holds the line. Undefined when they are not certain: an empty snippet may be
 * an empty line or a snippet nobody saved.
 */
export function draftSuggestionTarget(draft: {
  side: ThreadSide;
  line: number;
  startLine?: number;
  targetLines?: readonly string[];
  codeSnippet?: string;
}): readonly string[] | undefined {
  if (draft.side !== 'RIGHT') return undefined;
  const count = draft.line - (draft.startLine ?? draft.line) + 1;
  if (draft.targetLines) return draft.targetLines.length === count ? draft.targetLines : undefined;
  if (count === 1 && draft.codeSnippet && !draft.codeSnippet.includes('\n')) return [draft.codeSnippet];
  return undefined;
}

// Chat-drafted suggestions (#405, phase 5): lib/chat-context.ts `suggestionDraftMessage` asks for them.

export type DraftedSuggestionResult =
  | { ok: true; lines: string[] }
  | { ok: false; reason: 'missing' | 'several' | 'unclosed'; message: string };

/**
 * The replacement lines in a model's answer to a suggestion request: the lines between `<replacement>` and
 * `</replacement>`, verbatim (fences and indentation kept; carriage returns dropped). Fails closed: no block, an
 * unclosed one, or more than one gives no lines, since then it is not certain which text replaces the selection. An
 * empty block is a suggestion to delete the lines.
 */
export function parseDraftedSuggestion(answer: string): DraftedSuggestionResult {
  const lines = answer.split(/\r?\n/);
  const opens: number[] = [],
    closes: number[] = [];
  lines.forEach((line, i) => {
    const tag = line.trim();
    if (tag === DRAFTED_SUGGESTION_OPEN) opens.push(i);
    else if (tag === DRAFTED_SUGGESTION_CLOSE) closes.push(i);
  });
  if (!opens.length && !closes.length)
    return { ok: false, reason: 'missing', message: 'The answer held no replacement text, so nothing was drafted.' };
  if (opens.length > 1 || closes.length > 1)
    return {
      ok: false,
      reason: 'several',
      message: 'The answer held more than one replacement, so nothing was drafted. Try again.',
    };
  if (opens.length !== 1 || closes.length !== 1 || closes[0] < opens[0])
    return { ok: false, reason: 'unclosed', message: 'The answer’s replacement text was cut off, so nothing was drafted.' };
  return { ok: true, lines: lines.slice(opens[0] + 1, closes[0]).map((line) => line.replace(/\r$/, '')) };
}

/**
 * The replacement a file chat answer offers for the selection: its one closed ```suggestion block. Undefined when it has
 * none or several, so Use as suggestion never has to guess which code is meant.
 */
export function chatAnswerSuggestion(answer: string): string[] | undefined {
  const blocks = parseSuggestions(answer);
  return blocks.length === 1 && blocks[0].closed ? blocks[0].lines : undefined;
}

/**
 * Whether code a question quoted (`code`, as the selection read it) is the whole text of `lines` and still reads so.
 * The first line may leave out its indentation (a selection that starts at the code); every line may leave out trailing
 * spaces and carriage returns. Nothing else may be missing: an answer written for part of a line never replaces it.
 */
export function selectionFitsLines(code: string, lines: readonly string[]): boolean {
  const end = (text: string) => text.replace(/[ \t\r]+$/, '');
  const parts = code.split('\n').map(end);
  const target = lines.map(end);
  if (!target.length || parts.length !== target.length) return false;
  return parts.every((part, i) => {
    if (part === target[i]) return true;
    if (i > 0 || !target[i].endsWith(part)) return false;
    return /^[ \t]*$/.test(target[i].slice(0, target[i].length - part.length)) && part.trim() !== '';
  });
}

/** Whether a drafted suggestion's lines (`sent`, as they were asked about) are still the composer's (`current`). */
export function draftedLinesCurrent(sent: readonly string[], current: readonly string[] | undefined): boolean {
  if (!current || current.length !== sent.length) return false;
  return sent.every((line, i) => line.replace(/\r$/, '') === current[i].replace(/\r$/, ''));
}

/** What Use as suggestion hands Changes: the selection's new lines, as quoted, and the answer's replacement for them. */
export interface ChatAnswerSuggestion {
  startLine: number;
  line: number;
  /** The selected code as the question quoted it, without its location line. */
  code: string;
  lines: string[];
}
type ChatTurn = { role: 'user' | 'assistant'; content: string; selection?: string; isStreaming?: boolean; error?: string; stopped?: boolean };
/**
 * The suggestion a file chat answer (`messages[index]`) offers for its question's selection, or undefined: the question
 * must quote new lines of `path`, and the finished answer must hold exactly one closed ```suggestion block.
 */
export function answerSuggestion(messages: readonly ChatTurn[], index: number, path: string): ChatAnswerSuggestion | undefined {
  const answer = messages.at(index),
    question = index > 0 ? messages.at(index - 1) : undefined;
  if (answer?.role !== 'assistant' || answer.isStreaming || answer.error || answer.stopped || !answer.content) return undefined;
  if (question?.role !== 'user' || !question.selection) return undefined;
  const selection = parseChatSelection(question.selection);
  if (selection.side !== 'after' || !selection.startLine || (selection.path && selection.path !== path)) return undefined;
  const lines = chatAnswerSuggestion(answer.content);
  if (!lines) return undefined;
  return { startLine: selection.startLine, line: selection.endLine ?? selection.startLine, code: selection.code, lines };
}

/**
 * `text` with its first suggestion block replaced by one of `lines` (a newer draft of the same change), or with one added
 * at the end when it has none. `caret` is at the end of the new block's last line, as `insertSuggestion` puts it.
 */
export function replaceSuggestion(text: string, lines: readonly string[]) {
  const block = parseSuggestions(text).at(0);
  if (!block) return insertSuggestion(text.trimEnd(), lines);
  const rows = text.split('\n');
  const fresh = suggestionBody(lines).split('\n');
  const before = rows.slice(0, block.start).join('\n');
  const start = block.start ? before.length + 1 : 0;
  const next = [...rows.slice(0, block.start), ...fresh, ...rows.slice(block.end + 1)].join('\n');
  const inner = fresh.slice(0, -1).join('\n');
  // The end of the last replacement line; for an empty block, the start of the closing fence.
  const caret = start + (lines.length ? inner.length : inner.length + 1);
  return { text: next, caret, start };
}
