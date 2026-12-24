/**
 * Find on this screen (⌘F, Ctrl+F on Windows and Linux): the shared types, keys and pure rules.
 *
 * Chromium's find in page does the search, through Electron (`webContents.findInPage`, src/find-bar.ts). It reads the
 * light DOM and shadow roots, so it finds text inside diffs, and it reaches text that content-visibility skips. The bar
 * is its own small page in a view over the window (src/find-bar/), so its search field is never one of the matches,
 * and a dialog's focus trap does not take its focus away.
 *
 * Text that is not in the DOM is not found. The Changes stream mounts only the files near the view, so while a query
 * is active it also mounts the files whose data matches the query (`streamFindPlan`), within a budget; the count says
 * "+" when the budget left matching files out. lib/find-controller.ts runs a query and collects the notes.
 */

export interface FindQuery {
  text: string;
  matchCase: boolean;
}

/** What the bar sends: each key stroke's query, a step, or closing. */
export type FindCommand =
  | { type: 'query'; text: string; matchCase: boolean }
  | { type: 'step'; forward: boolean }
  | { type: 'close' };

/** What the page shows in the bar. */
export interface FindBarState {
  /** "3 of 12", "3 of 12+", "No matches", or empty with no query. */
  label: string;
  /** What the search did not cover, in words. */
  notes: string[];
  /** The bar follows the app's theme. */
  dark: boolean;
}

/** Electron's `found-in-page` result, as main forwards it. */
export interface FindResult {
  requestId: number;
  activeMatchOrdinal: number;
  matches: number;
  finalUpdate: boolean;
}

export interface FindSearchOptions {
  forward: boolean;
  /** A new search session (Electron's `findNext: true`), not a step from the active match. */
  newSession: boolean;
  matchCase: boolean;
}

/** The page's side of the IPC (src/find-page-api.ts). */
export interface FindPageApi {
  /** Shows the bar and focuses its field, with its text selected. */
  open: (dark: boolean) => void;
  /** Runs Chromium's find in page. Resolves with the request id its results carry. */
  search: (text: string, options: FindSearchOptions) => Promise<number>;
  /** Ends the search and clears the highlights. */
  stop: () => void;
  /** Sends what the bar shows. */
  state: (state: FindBarState) => void;
  onCommand: (callback: (command: FindCommand) => void) => () => void;
  onResult: (callback: (result: FindResult) => void) => () => void;
  /** A find key main took from the page, from any of its frames (src/find-bar.ts). */
  onKey: (callback: (action: FindKeyAction) => void) => () => void;
}

/** What a find key in the page does (`findShortcut`). */
export type FindKeyAction = 'open' | 'next' | 'previous';

/** The bar's side of the IPC (src/find-bar-preload.ts). */
export interface FindBarApi {
  platform: string;
  command: (command: FindCommand) => void;
  /** The bar's content height, so main sizes its view. */
  resize: (height: number) => void;
  onState: (callback: (state: FindBarState) => void) => () => void;
  /** The bar was opened or ⌘F was pressed again: focus the field and select its text. */
  onOpen: (callback: (dark: boolean) => void) => () => void;
  /** The page loaded again, with no query: empty the field and the count. */
  onReset: (callback: () => void) => () => void;
}

/** The longest query sent to Chromium; main refuses longer ones. */
export const FIND_MAX_LENGTH = 500;

type Keys = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean };

/** ⌘ on macOS, Ctrl elsewhere, and not both. */
function primary(event: Keys, mac: boolean) {
  return !event.altKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
}

/**
 * A key in the page: ⌘F (Ctrl+F) opens the bar. While the bar is open, ⌘G and ⇧⌘G (macOS) step; with the bar closed,
 * ⇧⌘G keeps its own meaning (regenerate the explanation). In a worktree terminal on Windows and Linux, Ctrl+F is the
 * shell's (forward one character), so the terminal keeps it there.
 */
export function findShortcut(event: Keys, context: { mac: boolean; open: boolean; inTerminal: boolean }): FindKeyAction | undefined {
  if (event.isComposing || !primary(event, context.mac)) return undefined;
  const key = event.key.toLowerCase();
  if (key === 'f' && !event.shiftKey) return !context.mac && context.inTerminal ? undefined : 'open';
  if (key === 'g' && context.mac && context.open) return event.shiftKey ? 'previous' : 'next';
  return undefined;
}

/** A key in the bar's field: Enter and ⇧Enter step, Esc closes, ⌘F selects the text, ⌘G and ⇧⌘G step (macOS). */
export function findBarKey(event: Keys, mac: boolean): 'next' | 'previous' | 'close' | 'select' | undefined {
  if (event.isComposing) return undefined;
  if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) return event.shiftKey ? 'previous' : 'next';
  if (event.key === 'Escape') return 'close';
  if (!primary(event, mac)) return undefined;
  const key = event.key.toLowerCase();
  if (key === 'f' && !event.shiftKey) return 'select';
  if (key === 'g' && mac) return event.shiftKey ? 'previous' : 'next';
  return undefined;
}

/** "3 of 12": the active match and the total; "+" when matching text was left out of the search. */
export function findCountLabel(query: string, result: { active: number; total: number } | undefined, more: boolean): string {
  if (!query || !result) return '';
  if (!result.total) return 'No matches';
  return `${result.active} of ${result.total}${more ? '+' : ''}`;
}

// ── The Changes stream ───────────────────────────────────────────

/** A file of the stream, as its data has it (components/CommitDiffStream.tsx `StreamFile`). */
export interface FindStreamFile {
  file: {
    path: string;
    previousPath?: string;
    /** Absent when the patch is loaded only as the file opens (a large PR). */
    patch?: string;
  };
  /** Viewed files show folded (only their header, with the path) unless the reader opened one. */
  viewed: boolean;
}

/** The stream's files to mount for a query, and what the search leaves out. */
export interface FindStreamPlan {
  /** Indexes to mount, in stream order. */
  mount: number[];
  /** Indexes of `mount` that match in their lines, not only in their path. */
  content: number[];
  /** Files that match but are not mounted: past the budget. */
  more: number;
  /** Files whose patch is not loaded and that do not show open: their lines cannot be searched, only their path. */
  unsearched: number;
  /** Viewed files that match in their lines but show folded, so their lines are not searched. */
  foldedViewed: number;
}

/** At most this many files mount for a query beyond the ones in view, */
export const FIND_MAX_FILES = 40;
/** and at most this many patch lines among them: each line is DOM, and a mounted file draws all its lines. */
export const FIND_MAX_LINES = 6000;

/**
 * Text as Chromium's find compares it with Match case off: accents and other combining marks ignored ("cafe" finds
 * "café"), and case folded. With Match case on, Chromium compares the text as it is.
 */
export function findFold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Whether `text` has the query in it, the way Chromium's find matches. `folded`: `findFold(text)`, when kept. */
export function findMatches(text: string | undefined, query: FindQuery, folded?: string): boolean {
  if (!text || !query.text) return false;
  return query.matchCase ? text.includes(query.text) : (folded ?? findFold(text)).includes(findFold(query.text));
}

const foldedPatches = new WeakMap<object, { patch: string; lines: number; folded: string }>();

function patchOf({ file }: FindStreamFile) {
  if (!file.patch) return undefined;
  const cached = foldedPatches.get(file);
  if (cached && cached.patch === file.patch) return cached;
  let lines = 1;
  for (let i = file.patch.indexOf('\n'); i >= 0; i = file.patch.indexOf('\n', i + 1)) lines++;
  const entry = { patch: file.patch, lines, folded: findFold(file.patch) };
  foldedPatches.set(file, entry);
  return entry;
}

/**
 * Which files of the stream to mount so Chromium's find reaches their matches. A file matches by its path, or by its
 * patch. The raw patch is searched: a line's text is in it as shown, so a file that shows a match is never left out;
 * one whose match spans a +/- prefix mounts for nothing, which costs only time.
 * A viewed file shows folded unless the reader opened it (`open`: mounted viewed files that show open). An open one
 * is searched like any other; a folded one that matches in its lines is counted (`foldedViewed`), and mounts only if
 * its path matches, as its lines would not show.
 * Files are taken from `start` (the file in view) on, then from the top, until FIND_MAX_FILES or FIND_MAX_LINES.
 * `mounted`: the files mounted now, which load their own lines.
 */
export function streamFindPlan(
  files: readonly FindStreamFile[],
  query: FindQuery,
  start = 0,
  mounted: ReadonlySet<number> = new Set(),
  budget = { files: FIND_MAX_FILES, lines: FIND_MAX_LINES },
  open: ReadonlySet<number> = new Set()
): FindStreamPlan {
  const plan: FindStreamPlan = { mount: [], content: [], more: 0, unsearched: 0, foldedViewed: 0 };
  if (!query.text) return plan;
  let lines = 0;
  const from = Math.min(Math.max(0, start), Math.max(0, files.length - 1));
  for (let step = 0; step < files.length; step++) {
    const index = (from + step) % files.length;
    const file = files[index];
    const shows = !file.viewed || open.has(index);
    const patch = patchOf(file);
    const inPatch = !!patch && findMatches(patch.patch, query, query.matchCase ? undefined : patch.folded);
    const inContent = inPatch && shows;
    if (inPatch && !shows) plan.foldedViewed++;
    const inPath = findMatches(file.file.path, query) || findMatches(file.file.previousPath, query);
    // A mounted file that shows open loads its lines as it shows.
    if (!file.file.patch && !(mounted.has(index) && shows)) plan.unsearched++;
    if (!inContent && !inPath) continue;
    const cost = inContent ? patch.lines : 1;
    if (plan.mount.length && (plan.mount.length >= budget.files || lines + cost > budget.lines)) {
      plan.more++;
      continue;
    }
    lines += cost;
    plan.mount.push(index);
    if (inContent) plan.content.push(index);
  }
  plan.mount.sort((a, b) => a - b);
  plan.content.sort((a, b) => a - b);
  return plan;
}

/**
 * The notes for what a stream's plan left out. `folded`: mounted files that match in their lines but show folded (Collapse
 * test files, or a viewed file folded again); the plan's folded viewed files are added to it. `hidden`: mounted files
 * that show open but whose match is only in a collapsed part (quiet changes, tag folds, unchanged since your review).
 */
export function streamFindNotes(plan: FindStreamPlan, folded: number, hidden = 0): string[] {
  const notes: string[] = [];
  const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const allFolded = folded + plan.foldedViewed;
  if (plan.more) notes.push(`${count(plan.more, 'more file in Changes matches', 'more files in Changes match')}. Type more to narrow the search.`);
  if (allFolded) notes.push(`${count(allFolded, 'matching file in Changes is folded. Expand it', 'matching files in Changes are folded. Expand them')} to search the lines.`);
  if (hidden)
    notes.push(`${count(hidden, 'file in Changes matches only in a collapsed section. Expand it', 'files in Changes match only in collapsed sections. Expand them')} to search the lines.`);
  if (plan.unsearched) notes.push(`${count(plan.unsearched, 'file in Changes is not loaded. Only its name is', 'files in Changes are not loaded. Only their names are')} searched.`);
  return notes;
}

// ── IPC payloads ─────────────────────────────────────────────────

/** A command from the bar, checked: main passes only these on to the page. */
export function parseFindCommand(value: unknown): FindCommand | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const command = value as Record<string, unknown>;
  if (command.type === 'close') return { type: 'close' };
  if (command.type === 'step' && typeof command.forward === 'boolean') return { type: 'step', forward: command.forward };
  if (command.type === 'query' && typeof command.text === 'string' && command.text.length <= FIND_MAX_LENGTH && typeof command.matchCase === 'boolean')
    return { type: 'query', text: command.text, matchCase: command.matchCase };
  return undefined;
}

/** The bar's state from the page, checked: short labels and at most a few notes. */
export function parseFindState(value: unknown): FindBarState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const state = value as Record<string, unknown>;
  if (typeof state.label !== 'string' || state.label.length > 80 || typeof state.dark !== 'boolean' || !Array.isArray(state.notes)) return undefined;
  const notes = state.notes.filter((note): note is string => typeof note === 'string' && note.length <= 300).slice(0, 6);
  return { label: state.label, notes, dark: state.dark };
}
