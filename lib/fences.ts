/**
 * Fences: when a PR removes a guard (an `if`, an early exit inside a condition, a `try`/`catch`), show why the guard was
 * added, when the trail is clear. The guard's line is blamed at the PR's base, followed through commits that only moved
 * or reformatted it, and the commit that wrote it is mapped to its PR. A card shows only when that PR looks like a fix.
 *
 * This file holds what is pure: the shapes, the patch reader, the follow decision, the PR choice, the fix filter and the
 * words. The pipeline is lib/fences-pipeline.ts; guard detection is lib/fences-guards.ts. Fail closed everywhere: an
 * unclear trail, missing history, or an origin no single merged PR owns gives no card. A reason is never guessed.
 */

/** What one run may do: guard candidates per PR, files read, commits followed per guard, and its time. */
export const FENCE_CAPS = {
  candidates: 15,
  files: 40,
  hops: 3,
  budgetMs: 30_000,
  /** A patch longer than this is not read: a huge rewrite has no guard worth a card. */
  patchChars: 400_000,
  /** Guards followed at once. */
  concurrency: 3,
};
export type FenceCaps = typeof FENCE_CAPS;

export type GuardKind = 'if' | 'exit' | 'try';

/** A guard among a file's removed lines, found by tree-sitter on the base side (lib/fences-guards.ts). */
export interface GuardCandidate {
  kind: GuardKind;
  /** The guard's first and last line on the base side, from 1. Every line between is removed by the PR. */
  start: number;
  end: number;
  /** The column the guard starts at, from 0: two guards on one line are told apart by it. */
  column: number;
  /** The line blamed: the guard's first line, or for a `try` its `catch` (or `except`) line. */
  anchor: number;
  /** The anchor line's text, trimmed. */
  text: string;
}

/** The PR a guard came from, as a card shows it. */
export interface FenceOrigin {
  number: number;
  /** Verbatim. */
  title: string;
  url: string;
  author?: string;
  /** ISO time the PR merged. */
  mergedAt: string;
  /** Why it counts as a fix: a word in its title or branch, or an issue it closes. */
  reason: 'title' | 'branch' | 'issue';
}

export interface FenceCard {
  /** `path:line:column:kind`, unique in one result (fenceCardId). */
  id: string;
  path: string;
  /** The guard's first removed line, on the base (old) side. */
  line: number;
  kind: GuardKind;
  /** The guard's blamed line, trimmed. */
  guard: string;
  /** The commit that wrote the guard's line. */
  commit: string;
  origin: FenceOrigin;
}

/** What happened to one candidate: a card, or why there is none. */
export type FenceOutcome = 'card' | 'not-fix' | 'no-pr' | 'unclear' | 'no-blame' | 'skipped';

export interface FenceTrail {
  path: string;
  line: number;
  kind: GuardKind;
  guard: string;
  outcome: FenceOutcome;
  /** The origin commit, when blame found one. */
  commit?: string;
  /** The origin PR, when one was found, fix or not. */
  pr?: { number: number; title: string };
  /** Commits followed past a move or reformat. */
  hops?: number;
}

export interface FencesResult {
  /** Guard candidates looked at (at most FENCE_CAPS.candidates). */
  candidates: number;
  /** Candidates whose origin PR was found. */
  origins: number;
  cards: FenceCard[];
  /** Files or candidates past a cap: the result may miss cards, but the same request gives the same result, so it is kept. */
  capped?: boolean;
  /** Candidates not followed in time, or a read that failed: the result may miss cards, and the next read may not. Never kept. */
  partial?: boolean;
  /** Each candidate's trail, for the measurement script and diagnostics. */
  trails?: FenceTrail[];
}

export const EMPTY_FENCES: FencesResult = { candidates: 0, origins: 0, cards: [] };

/** Whether a result may be kept: anything but a time-limited or failed read. A capped one is deterministic. */
export const keepFencesResult = (result: Pick<FencesResult, 'partial'>) => !result.partial;

/** A card's id: its file, line, column and kind, so two guards on one line differ. */
export const fenceCardId = (card: { path: string; line: number; column: number; kind: GuardKind }) =>
  `${card.path}:${card.line}:${card.column}:${card.kind}`;

/** What the renderer asks for: the PR at its comparison base and head, and the files with removed lines. */
export interface FencesRequest {
  url: string;
  baseRepo?: string;
  baseSha: string;
  headSha: string;
  /** The files whose guards are read: modified or renamed, with removed lines, in a language with guard rules. */
  files: { path: string; previousPath?: string; status: string; patch?: string }[];
  /**
   * Every other line the PR adds, normalized (`normalizeLine`), in any file: a guard that comes back there was moved,
   * not removed. `addedUnknown` when some file's added lines could not be read (no patch, or past the cap): then no
   * guard can be shown to be removed, and there are no candidates.
   */
  added?: string[];
  addedUnknown?: boolean;
  /** Read without the reader asking: background priority and the automatic budget. */
  automatic?: boolean;
}

export const fencesKey = (request: Pick<FencesRequest, 'url' | 'baseSha' | 'headSha'>) =>
  `${request.url}\u0000${request.baseSha}\u0000${request.headSha}`;

/** The request as IPC delivered it, checked. Throws on anything malformed. */
export function readFencesRequest(raw: unknown): FencesRequest {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const text = (v: unknown, max = 4096) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined);
  const url = text(value.url);
  const baseSha = text(value.baseSha, 64);
  const headSha = text(value.headSha, 64);
  if (!url || !baseSha || !headSha || !/^[0-9a-f]{40}$/i.test(baseSha) || !Array.isArray(value.files) || value.files.length > 3000)
    throw new Error('The PR revision is missing.');
  const files = value.files.map((file: unknown) => {
    const f = file && typeof file === 'object' ? (file as Record<string, unknown>) : {};
    const path = text(f.path);
    const status = text(f.status, 40);
    if (!path || !status) throw new Error('The PR revision is missing.');
    const patch = typeof f.patch === 'string' && f.patch.length <= FENCE_CAPS.patchChars ? f.patch : undefined;
    const previousPath = text(f.previousPath);
    return { path, status, ...(previousPath ? { previousPath } : {}), ...(patch ? { patch } : {}) };
  });
  const baseRepo = text(value.baseRepo, 300);
  const added = value.added === undefined ? undefined : Array.isArray(value.added) && value.added.length <= FENCE_ADDED_LINES && value.added.every((line) => typeof line === 'string' && line.length <= FENCE_ADDED_LINE_CHARS) ? (value.added as string[]) : undefined;
  // Added lines that do not read as such are unknown: fail closed.
  const addedUnknown = value.addedUnknown === true || (value.added !== undefined && added === undefined);
  return {
    url,
    baseSha,
    headSha,
    files,
    ...(added ? { added } : {}),
    ...(addedUnknown ? { addedUnknown: true } : {}),
    ...(baseRepo ? { baseRepo } : {}),
    ...(value.automatic === true ? { automatic: true } : {}),
  };
}

/** The other files' added lines a request carries at most, and how long each may be once normalized. */
export const FENCE_ADDED_LINES = 50_000;
export const FENCE_ADDED_LINE_CHARS = 2_000;
/** The guard files a request carries at most. */
export const FENCE_REQUEST_FILES = 200;

/** One file of a PR's change list, as Changes or GitHub's file list gives it. */
export interface FenceChangeFile {
  path: string;
  previousPath?: string;
  status: string;
  additions?: number;
  deletions?: number;
  patch?: string;
}

/**
 * A PR's file list as a Fences request, for the app and the measurement script alike. `guardFile` says which files'
 * guards are read (a language with rules); those with removed lines and a readable patch go in `files`, up to
 * FENCE_REQUEST_FILES. Every other file's added lines go in `added`, normalized and deduplicated, so a guard moved into
 * an added file, or one past the file cap, is seen as moved. A file in a guard language that adds lines without a
 * readable patch makes the added lines unknown (fail closed).
 */
export function buildFencesRequest(
  pr: { url: string; baseRepo?: string; baseSha: string; headSha: string },
  changes: readonly FenceChangeFile[],
  guardFile: (path: string) => boolean
): FencesRequest {
  const files: FencesRequest['files'] = [];
  const added = new Set<string>();
  let addedUnknown = false;
  for (const file of changes) {
    const readable = !!file.patch && file.patch.length <= FENCE_CAPS.patchChars;
    const guards = guardFile(file.previousPath ?? file.path) || guardFile(file.path);
    const removedLines = file.deletions === undefined ? readable && patchLines(file.patch).removed.size > 0 : file.deletions > 0;
    if (readable && guards && removedLines && file.status !== 'added' && files.length < FENCE_REQUEST_FILES) {
      files.push({ path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}), status: file.status, patch: file.patch });
      continue;
    }
    if (!readable) {
      if (guards && file.status !== 'deleted' && file.status !== 'removed' && (file.additions ?? 1) > 0) addedUnknown = true;
      continue;
    }
    for (const line of patchLines(file.patch).added.values()) {
      const normalized = normalizeLine(line);
      if (normalized && normalized.length <= FENCE_ADDED_LINE_CHARS) added.add(normalized);
    }
  }
  if (added.size > FENCE_ADDED_LINES) addedUnknown = true;
  return {
    url: pr.url,
    ...(pr.baseRepo ? { baseRepo: pr.baseRepo } : {}),
    baseSha: pr.baseSha,
    headSha: pr.headSha,
    files,
    ...(addedUnknown ? { addedUnknown: true } : added.size ? { added: [...added] } : {}),
  };
}

// ── Patches ─────────────────────────────────────────────────────────────────

/** A line compared across commits: whitespace does not count, so a reindent or reformat of spaces is the same line. */
export const normalizeLine = (line: string) => line.replace(/\s+/g, '');

export interface PatchLines {
  /** Removed lines by old line number. */
  removed: Map<number, string>;
  /** Added lines by new line number. */
  added: Map<number, string>;
}

/** The removed and added lines of one file's unified patch (GitHub's `patch`, or Git's hunks without file headers). */
export function patchLines(patch: string | undefined): PatchLines {
  const removed = new Map<number, string>();
  const added = new Map<number, string>();
  if (!patch) return { removed, added };
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const line of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('\\')) continue;
    if (line.startsWith('-')) removed.set(oldLine++, line.slice(1));
    else if (line.startsWith('+')) added.set(newLine++, line.slice(1));
    else {
      oldLine++;
      newLine++;
    }
  }
  return { removed, added };
}

// ── Following a line back ───────────────────────────────────────────────────

/** One file of a commit, as GitHub's commit API or `git show` gives it. */
export interface CommitFile {
  path: string;
  previousPath?: string;
  status: string;
  /** Absent when the patch was too large to send, or the file is binary. */
  patch?: string;
}
export interface CommitInfo {
  sha: string;
  parents: string[];
  files: CommitFile[];
  /** The file list was cut (GitHub sends at most 300 files). */
  truncated?: boolean;
}

/**
 * What a commit did to a guard's line, from its patch:
 * - `introduced`: it added the line, and removed no line that reads the same (whitespace aside);
 * - `moved`: it added the line and removed one that reads the same, so the line is older: follow it to `from`, the
 *   removed copy's place in the commit's parent;
 * - `unclear`: the line is not among its added lines (a missing patch, a cut file list), or the copy it came from cannot
 *   be told apart. Fail closed: no card.
 */
export type FollowDecision =
  | { kind: 'introduced' }
  | { kind: 'moved'; from: { path: string; line: number; text: string } }
  | { kind: 'unclear'; why: string };

export function followDecision(commit: CommitInfo, text: string, path: string): FollowDecision {
  const wanted = normalizeLine(text);
  if (!wanted) return { kind: 'unclear', why: 'blank line' };
  const added: { file: CommitFile; line: number }[] = [];
  const removed: { file: CommitFile; line: number; text: string }[] = [];
  let missingPatch = false;
  for (const file of commit.files) {
    if (file.patch === undefined) {
      if (file.path === path || file.previousPath === path) missingPatch = true;
      continue;
    }
    const lines = patchLines(file.patch);
    for (const [line, content] of lines.added) if (normalizeLine(content) === wanted) added.push({ file, line });
    for (const [line, content] of lines.removed) if (normalizeLine(content) === wanted) removed.push({ file, line, text: content });
  }
  // The guard's own file without a patch: what the commit did there cannot be read, whatever the other files show.
  if (missingPatch) return { kind: 'unclear', why: 'patch missing' };
  if (!added.length) return { kind: 'unclear', why: commit.truncated ? 'file list cut' : 'line not added here' };
  // A cut file list could hide the copy the line moved from.
  if (commit.truncated) return { kind: 'unclear', why: 'file list cut' };
  if (!removed.length) return { kind: 'introduced' };
  // Moved or reformatted: the removed copy in the same file first (a reindent), else the only one anywhere (a move).
  const ours = added.find((hit) => hit.file.path === path) ?? added[0];
  const oldPath = ours.file.previousPath ?? ours.file.path;
  const same = removed.filter((hit) => (hit.file.previousPath ?? hit.file.path) === oldPath);
  const from = same.length === 1 ? same[0] : same.length === 0 && removed.length === 1 ? removed[0] : undefined;
  if (!from) return { kind: 'unclear', why: 'several copies' };
  return { kind: 'moved', from: { path: from.file.previousPath ?? from.file.path, line: from.line, text: from.text } };
}

// ── The origin PR ───────────────────────────────────────────────────────────

/** A PR GitHub associates with a commit. */
export interface CommitPull {
  number: number;
  title: string;
  url: string;
  headRefName?: string;
  merged: boolean;
  mergedAt?: string | null;
  author?: string;
  mergeCommit?: string;
  /** The repository the PR merges into, `owner/name`. */
  baseRepo?: string;
  /** The labels of each issue the PR closes, one list per issue. */
  closingIssueLabels?: string[][];
}

/**
 * The one merged PR into `repo` that brought `commit`: the only merged one, or among several the one whose merge commit
 * it is. Undefined when there is none (a direct push, a rewritten history) or it is ambiguous.
 */
export function originPull(pulls: readonly CommitPull[], commit: string, repo: string): CommitPull | undefined {
  const merged = pulls.filter((pull) => pull.merged && pull.mergedAt && (!pull.baseRepo || pull.baseRepo.toLowerCase() === repo.toLowerCase()));
  if (merged.length === 1) return merged[0];
  const exact = merged.filter((pull) => pull.mergeCommit === commit);
  return exact.length === 1 ? exact[0] : undefined;
}

/** Words that mark a fix, in a PR's title or branch, as whole words, any case. */
const FIX_WORD = /(?:^|[^a-z0-9])(fix(?:e[sd]|ing)?|bug(?:s|fix(?:es)?)?|crash(?:e[sd]|ing)?|hotfix(?:e[sd])?|revert(?:s|ed|ing)?|regressions?|security|cve)(?=$|[^a-z0-9])/i;

/** Whether a title or branch name holds a fix word. `prefix-fix` and `fix/login` count; `prefix` and `fixture` do not. */
export const hasFixWord = (text: string | undefined) => !!text && FIX_WORD.test(text);

/** A conventional-commit type at the start of a title: `fix:`, `fix(api):`, `feat!:`. */
const COMMIT_TYPE = /^\s*([a-z]+)(?:\([^)]*\))?!?:\s*/i;
/** Types that are themselves a fix: `fix:`, `hotfix:`, `revert:`, `security:`. */
const FIX_TYPES = new Set(['fix', 'fixes', 'bugfix', 'bug', 'hotfix', 'revert', 'security']);
/**
 * A clause that starts with a fix word, as a verb or a label: "Fix crash…", "Fixes #3", "Revert…", "Hotfix…". A fix word
 * after another word ("add fix desk", "stall fixes") or inside one ("fixdesk", "fixture") is part of a name.
 */
const LEADING_FIX = /^\s*(?:fix(?:e[sd]|ing)?|bug(?:fix(?:es)?)?|crash(?:e[sd]|ing)?|hotfix(?:e[sd])?|revert(?:s|ed|ing)?|regressions?|security|cve)(?=$|[^a-z0-9])/i;

/**
 * Whether a title says the PR is a fix: a fix type (`fix:`, `fix(api):`, `hotfix:`), or a fix word that starts the title
 * after any type prefix ("Fix crash when…", "test: fix 6 smoke cases"). A prefix is not trusted beyond that: many repos
 * use none, and many PRs that do are mislabelled. "feat: add fix desk triage" and "Overview page, and stall fixes" do
 * not count: their fix word follows another word.
 */
export function titleIsFix(title: string | undefined): boolean {
  if (!title) return false;
  const typed = COMMIT_TYPE.exec(title);
  if (typed && FIX_TYPES.has(typed[1].toLowerCase())) return true;
  return LEADING_FIX.test(typed ? title.slice(typed[0].length) : title);
}

/** A typed title whose type is not a fix (`feat:`, `chore:`…): a weak hint, which only settles a branch word. */
const typedNotFix = (title: string) => {
  const typed = COMMIT_TYPE.exec(title);
  return !!typed && !FIX_TYPES.has(typed[1].toLowerCase());
};

/** A merge ("Merge branch…", "Merge pull request…"): a catch-up, never the PR that wrote a line. */
const MERGE_TITLE = /^\s*merge\b/i;
export const notAFix = (title: string | undefined) => !!title && MERGE_TITLE.test(title);

/** Issue labels that mark a bug, as whole words, any case: `bug`, `type: regression`, `P1-crash`, `Security`. */
const BUG_LABEL = /(?:^|[^a-z0-9])(bugs?|regressions?|crash(?:es)?|security|defects?|incidents?|hotfix(?:es)?)(?=$|[^a-z0-9])/i;
export const isBugLabel = (label: string) => BUG_LABEL.test(label);

/**
 * Whether an origin PR's words say it is a fix: its title (titleIsFix), a fix word in its branch unless the title is
 * typed as something else, or an issue it closes that carries a bug-like label. A feature PR that merely closes an
 * issue does not count, and neither does a merge. What the PR changed weighs more: the pipeline drops an origin whose
 * commit touched only tests or tooling (productPath in lib/fences-pipeline.ts), whatever its words.
 * The reason, or undefined for no card.
 */
export function fixReason(pull: Pick<CommitPull, 'title' | 'headRefName' | 'closingIssueLabels'>): FenceOrigin['reason'] | undefined {
  if (notAFix(pull.title)) return undefined;
  if (titleIsFix(pull.title)) return 'title';
  // The tiebreak: a title typed as something else (`feat:`) with no fix word of its own outweighs a branch word.
  if (!typedNotFix(pull.title) && hasFixWord(pull.headRefName)) return 'branch';
  if (pull.closingIssueLabels?.some((labels) => labels.some(isBugLabel))) return 'issue';
  return undefined;
}

// ── Words ───────────────────────────────────────────────────────────────────

/** "3 months ago", from the PR's merge time: days under a month, months under two years, then years. */
export function fenceAge(mergedAt: string, now = Date.now()): string {
  const then = Date.parse(mergedAt);
  if (!Number.isFinite(then)) return 'earlier';
  const days = Math.max(0, Math.floor((now - then) / 86_400_000));
  if (days < 1) return 'today';
  if (days < 31) return days === 1 ? 'yesterday' : `${days} days ago`;
  const months = Math.floor(days / 30.44);
  if (months < 24) return months <= 1 ? '1 month ago' : `${months} months ago`;
  const years = Math.floor(days / 365.25);
  return `${years} years ago`;
}

/** "Added 3 months ago in #312". */
export const fenceAddedText = (card: Pick<FenceCard, 'origin'>, now = Date.now()) =>
  `Added ${fenceAge(card.origin.mergedAt, now)} in #${card.origin.number}`;

/** The marker's accessible name. */
export const fenceMarkerLabel = (card: Pick<FenceCard, 'origin'>) => `Removes a guard added in #${card.origin.number}: show why`;

/** One item per origin PR, in the cards' order, each pointing at its first card. */
export function fenceLineItems(cards: readonly FenceCard[]): { number: number; card: FenceCard }[] {
  const seen = new Set<number>();
  const items: { number: number; card: FenceCard }[] = [];
  for (const card of cards) {
    if (seen.has(card.origin.number)) continue;
    seen.add(card.origin.number);
    items.push({ number: card.origin.number, card });
  }
  return items;
}

/** "This PR removes 2 earlier fixes", or undefined without cards. */
export function fenceLineText(cards: readonly FenceCard[]): string | undefined {
  const count = fenceLineItems(cards).length;
  if (!count) return undefined;
  return `This PR removes ${count === 1 ? 'an earlier fix' : `${count} earlier fixes`}`;
}

/** Cards checked as data: an export or a saved result read back. Malformed cards are dropped. */
export function readFenceCards(value: unknown): FenceCard[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw): FenceCard[] => {
    const card = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
    const origin = card?.origin && typeof card.origin === 'object' ? (card.origin as Record<string, unknown>) : undefined;
    if (!card || !origin) return [];
    const kind = card.kind === 'if' || card.kind === 'exit' || card.kind === 'try' ? card.kind : undefined;
    const reason = origin.reason === 'title' || origin.reason === 'branch' || origin.reason === 'issue' ? origin.reason : undefined;
    if (
      typeof card.path !== 'string' ||
      typeof card.line !== 'number' ||
      typeof card.guard !== 'string' ||
      typeof card.commit !== 'string' ||
      !kind ||
      !reason ||
      typeof origin.number !== 'number' ||
      typeof origin.title !== 'string' ||
      typeof origin.url !== 'string' ||
      !/^https:\/\/github\.com\//.test(origin.url) ||
      typeof origin.mergedAt !== 'string'
    )
      return [];
    const id = typeof card.id === 'string' && card.id.length <= 2200 && card.id.startsWith(`${card.path}:${card.line}:`) ? card.id : `${card.path}:${card.line}:0:${kind}`;
    return [
      {
        id,
        path: card.path,
        line: card.line,
        kind,
        guard: card.guard,
        commit: card.commit,
        origin: {
          number: origin.number,
          title: origin.title,
          url: origin.url,
          ...(typeof origin.author === 'string' ? { author: origin.author } : {}),
          mergedAt: origin.mergedAt,
          reason,
        },
      },
    ];
  });
}
