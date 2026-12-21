import type { SuggestionDiffRow } from './suggestions';
import { editablePath, editCommitHeadline, STAGED_EDIT_LIMIT, type EditDiff } from './staged-edits';
import { parseSuggestions, suggestionDiff, threadSuggestionTarget } from './suggestions';
import type { GitHubReviewComment, GitHubReviewThread } from './review-threads';
import { isPendingComment } from './review-threads';

/**
 * Applying other people's suggestions (#405, phases 3 and 4): what the renderer and main share. Pure: the request and
 * reply shapes, the default commit message with its co-author trailers, why a thread's suggestion can't be applied,
 * and the batch rules. src/pr-commit-service.ts checks all of it again against GitHub before it writes.
 */

/** One suggestion to apply: block `block` (0-based) of comment `commentId` in thread `threadId`. */
export interface SuggestionPick {
  threadId: string;
  commentId: string;
  block: number;
}

export interface SuggestionCommitRequest {
  prUrl: string;
  picks: SuggestionPick[];
  /**
   * Files whose staged quick edits (lib/staged-edits.ts) go into the same commit (#405, phase 6). Main reads the edits
   * from its own store, never from the renderer.
   */
  edits?: string[];
}
export interface SuggestionCommitWrite extends SuggestionCommitRequest {
  /** The head the confirmation showed. GitHub refuses the commit when the branch is anywhere else. */
  headSha: string;
  message: string;
  /** The confirmation's `digest`: main refuses a commit whose changes differ from what it showed. */
  digest: string;
}

/** One suggestion as the confirmation shows it: its lines at the head, and its diff. */
export interface PreparedSuggestion extends SuggestionPick {
  path: string;
  startLine: number;
  line: number;
  author: string | null;
  rows: SuggestionDiffRow[];
}
export interface SuggestionCommitPreview {
  prUrl: string;
  headSha: string;
  headBranch: string;
  headRepo: string;
  repository: string;
  /** The suggestions by file, in the order they were picked, then the staged edits with their diffs. */
  files: { path: string; suggestions: PreparedSuggestion[]; edit?: EditDiff }[];
  /** The default message: GitHub's, with a `Co-authored-by:` trailer per author whose GitHub id is known. */
  message: string;
  /** The `.github/workflows/` files the commit changes. */
  workflowFiles: string[];
  /** The sign-in lacks `workflow` and the commit changes workflow files: Commit stays disabled. */
  needsWorkflow: boolean;
  /** A hash of exactly what the commit writes (each file's path and new contents). */
  digest: string;
}
export interface SuggestionCommitResult {
  oid: string;
  url: string;
  /** Threads resolved after the commit, and those that could not be. */
  resolved: string[];
  unresolved: string[];
  /** The staged edits the commit holds, now removed from the store. */
  edits?: string[];
}

/** The head moved between the confirmation and the write: nothing was committed. Main and the renderer share it. */
export const SUGGESTION_HEAD_MOVED = 'The PR changed since you opened this. Nothing was committed.';
/** A suggestion or a staged edit changed between the confirmation and the write: nothing was committed. */
export const SUGGESTION_CHANGED = 'The suggestion changed since you opened this. Nothing was committed.';
export const EDIT_CHANGED = 'Your edits changed since you opened this. Nothing was committed.';
/** The most suggestions one commit takes. */
export const SUGGESTION_BATCH_LIMIT = 50;
export const SUGGESTION_MESSAGE_LIMIT = 10_000;

/** A GitHub user's noreply address, which links a commit to them: `<id>+<login>@users.noreply.github.com`. */
export function coAuthorTrailer(author: { login: string; databaseId?: number | null } | null | undefined) {
  if (!author || !/^[A-Za-z\d](?:[A-Za-z\d]|-(?=[A-Za-z\d])){0,38}$/.test(author.login)) return undefined;
  if (!Number.isSafeInteger(author.databaseId) || (author.databaseId ?? 0) < 1) return undefined;
  return `Co-authored-by: ${author.login} <${author.databaseId}+${author.login}@users.noreply.github.com>`;
}

/**
 * GitHub's default message: "Apply suggestion from @author" for one suggestion, "Apply suggestions from code review" for
 * several, then a `Co-authored-by:` trailer for each author whose id is known, once each. The viewer's own suggestions
 * get no trailer: the commit is theirs already.
 */
export function suggestionCommitMessage(
  authors: readonly ({ login: string; databaseId?: number | null } | null)[],
  viewer?: string
) {
  const first = authors[0];
  const headline =
    authors.length === 1 && first ? `Apply suggestion from @${first.login}` : 'Apply suggestions from code review';
  const trailers: string[] = [];
  for (const author of authors) {
    if (!author || (viewer && author.login.toLowerCase() === viewer.toLowerCase())) continue;
    const trailer = coAuthorTrailer(author);
    if (trailer && !trailers.includes(trailer)) trailers.push(trailer);
  }
  return trailers.length ? `${headline}\n\n${trailers.join('\n')}` : headline;
}

/**
 * The default message for a commit of suggestions and staged edits: GitHub's suggestion message when there are only
 * suggestions, GitHub's web editor's "Update <file>" when there are only edits, and "Apply suggestions from code
 * review" with the suggestions' trailers when there are both.
 */
export function commitMessage(
  authors: readonly ({ login: string; databaseId?: number | null } | null)[],
  edits: readonly string[],
  viewer?: string
) {
  if (!edits.length) return suggestionCommitMessage(authors, viewer);
  if (!authors.length) return editCommitHeadline(edits);
  const message = suggestionCommitMessage(authors, viewer);
  const newline = message.indexOf('\n');
  return `Apply suggestions from code review${newline < 0 ? '' : message.slice(newline)}`;
}

/** A commit message as `createCommitOnBranch` takes it: the first line, and the rest. */
export function splitCommitMessage(message: string) {
  const text = message.replace(/\r\n?/g, '\n').trim();
  const newline = text.indexOf('\n');
  if (newline < 0) return { headline: text, body: '' };
  return { headline: text.slice(0, newline).trim(), body: text.slice(newline + 1).replace(/^\n+/, '').trimEnd() };
}

type Thread = Pick<
  GitHubReviewThread,
  'id' | 'path' | 'line' | 'startLine' | 'diffSide' | 'startDiffSide' | 'isOutdated'
>;
type Comment = Pick<GitHubReviewComment, 'id' | 'body' | 'diffHunk' | 'originalLine' | 'originalStartLine' | 'pullRequestReview' | 'sending'>;

/** A suggestion in a thread, with the lines it goes on at the head the thread was read at. */
export interface ThreadSuggestion extends SuggestionPick {
  path: string;
  startLine: number;
  line: number;
}

/**
 * Why block `block` of `comment` can't be applied, from what the thread says, or undefined when it may be: the file's
 * text at the head is checked by main. Fails closed: an outdated thread, old lines, unknown original lines or a range
 * that changed length never applies, so a suggestion never lands on lines that moved.
 */
export function suggestionApplyProblem(thread: Thread, comment: Comment, block: number): string | undefined {
  if (comment.sending || isPendingComment(comment)) return 'This comment isn’t on GitHub yet.';
  const blocks = parseSuggestions(comment.body);
  if (!Number.isSafeInteger(block) || block < 0 || block >= blocks.length) return 'This suggestion isn’t in the comment.';
  if (thread.isOutdated || thread.line == null)
    return 'The thread is on an earlier revision, so its lines may have moved. Apply it on GitHub, or ask for a new one.';
  if (thread.diffSide !== 'RIGHT') return 'Suggestions apply to new lines only.';
  const target = threadSuggestionTarget(thread, comment);
  if (!target) return 'The lines it was written against aren’t available, so it can’t be checked.';
  const start = thread.startLine ?? thread.line;
  if (thread.line - start + 1 !== target.length) return 'The lines changed since the suggestion was written.';
  if (!blocks[block].closed) return 'The suggestion block isn’t closed, so where it ends isn’t certain.';
  if (suggestionDiff(target, blocks[block].lines).every((row) => row.kind === 'context'))
    return 'It’s the same as the lines it was written against. There’s nothing to apply.';
  return undefined;
}

/** Where a thread's suggestion goes, when it may be applied. */
export function threadSuggestion(thread: Thread, comment: Comment, block: number): ThreadSuggestion | undefined {
  if (suggestionApplyProblem(thread, comment, block) || thread.line == null) return undefined;
  return {
    threadId: thread.id,
    commentId: comment.id,
    block,
    path: thread.path,
    startLine: thread.startLine ?? thread.line,
    line: thread.line,
  };
}

const range = (s: Pick<ThreadSuggestion, 'startLine' | 'line'>) =>
  s.startLine === s.line ? `line ${s.line}` : `lines ${s.startLine}–${s.line}`;

/**
 * Why `candidate` can't join `batch`, or undefined when it can. GitHub's rules: another alternative of the same comment
 * is already in it (several blocks in a comment are alternatives for the same lines), or it changes lines a suggestion
 * in the batch changes. Main checks overlaps again on the file's text.
 */
export function batchProblem(batch: readonly ThreadSuggestion[], candidate: ThreadSuggestion): string | undefined {
  if (batch.some((s) => s.commentId === candidate.commentId && s.block === candidate.block)) return undefined;
  if (batch.some((s) => s.commentId === candidate.commentId))
    return 'Another alternative from this comment is in the batch. A batch holds one of them.';
  const overlap = batch.find(
    (s) => s.path === candidate.path && s.startLine <= candidate.line && candidate.startLine <= s.line
  );
  if (overlap)
    return `It changes ${range(candidate)}, which overlaps a suggestion in the batch on ${range(overlap)}. Apply one of them first.`;
  if (batch.length >= SUGGESTION_BATCH_LIMIT) return `A batch holds at most ${SUGGESTION_BATCH_LIMIT} suggestions.`;
  return undefined;
}

/** "3 suggestions in 2 files". */
export function batchSummary(batch: readonly Pick<ThreadSuggestion, 'path'>[]) {
  const files = new Set(batch.map((s) => s.path)).size;
  return `${batch.length} ${batch.length === 1 ? 'suggestion' : 'suggestions'} in ${files} ${files === 1 ? 'file' : 'files'}`;
}

/** Checks a request's shape where it crosses into main. Throws with the reason. */
export function validateSuggestionRequest(req: unknown): asserts req is SuggestionCommitRequest {
  const r = req as Partial<SuggestionCommitRequest> | null;
  if (!r || typeof r !== 'object' || typeof r.prUrl !== 'string') throw new Error('Choose a pull request.');
  if (!Array.isArray(r.picks) || r.picks.length > SUGGESTION_BATCH_LIMIT)
    throw new Error(`Choose 1–${SUGGESTION_BATCH_LIMIT} suggestions.`);
  if (r.edits !== undefined) {
    if (!Array.isArray(r.edits) || r.edits.length > STAGED_EDIT_LIMIT || !r.edits.every(editablePath))
      throw new Error('The edits in this request are not valid.');
    if (new Set(r.edits).size !== r.edits.length) throw new Error('Each file’s edit is listed once.');
  }
  if (r.picks.length + (r.edits?.length ?? 0) < 1) throw new Error('Choose a suggestion or an edit to commit.');
  const id = (value: unknown) => typeof value === 'string' && /^[\w=+/-]{1,200}$/.test(value);
  for (const pick of r.picks as unknown[]) {
    const p = pick as Partial<SuggestionPick> | null;
    if (!p || !id(p.threadId) || !id(p.commentId) || !Number.isSafeInteger(p.block) || (p.block ?? -1) < 0 || (p.block ?? 0) > 100)
      throw new Error('A suggestion in this request is not valid.');
  }
  const comments = r.picks.map((p) => p.commentId);
  if (new Set(comments).size !== comments.length)
    throw new Error('A batch holds one suggestion from each comment.');
}
export function validateSuggestionWrite(req: unknown): asserts req is SuggestionCommitWrite {
  validateSuggestionRequest(req);
  const r = req as Partial<SuggestionCommitWrite>;
  if (typeof r.headSha !== 'string' || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(r.headSha))
    throw new Error('The confirmed head commit is missing. Open the confirmation again.');
  if (typeof r.message !== 'string' || !splitCommitMessage(r.message).headline || r.message.length > SUGGESTION_MESSAGE_LIMIT)
    throw new Error(`Enter a commit message of at most ${SUGGESTION_MESSAGE_LIMIT.toLocaleString('en-US')} characters.`);
  if (typeof r.digest !== 'string' || !/^[a-f\d]{64}$/.test(r.digest))
    throw new Error('The confirmed change is missing. Open the confirmation again.');
}
