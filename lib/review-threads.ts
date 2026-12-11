import { isWorktreeUrl } from './local-url';
import type { DiffHunk, DiffSide, FileMetadata, ReviewGuide } from './types';
import { sourceForPath } from './workbench';
import { prepareReviewHunk } from './review-diff';

export interface GitHubReviewComment {
  updatedAt?: string;
  diffHunk?: string;
  /** `state` is absent in older saved discussions. `PENDING` means the author has not submitted it. */
  pullRequestReview?: { id: string; state?: string };
  /** Hidden on GitHub by a maintainer or the author. Absent in older saved discussions. */
  isMinimized?: boolean;
  minimizedReason?: string | null;
  viewerCanUpdate?: boolean;
  viewerCanDelete?: boolean;
  /**
   * Where the comment was written: its lines in `originalCommit`, which `diffHunk` shows, so a suggestion's target lines
   * can be read (lib/suggestions.ts `hunkTargetLines`). Absent in older saved discussions.
   */
  originalLine?: number | null;
  originalStartLine?: number | null;
  originalCommit?: { oid: string } | null;
  id: string;
  body: string;
  createdAt: string;
  url: string;
  author: { login: string; avatarUrl: string; __typename?: string } | null;
  /**
   * The reader's write, shown before GitHub confirmed it. Not GitHub's pending review comment
   * (`isPendingComment`). See lib/optimistic-patches.ts.
   */
  sending?: true;
}
/** Your own review comment that you have not submitted yet. Only you can see it on GitHub. */
export const isPendingComment = (comment: Pick<GitHubReviewComment, 'pullRequestReview'>) =>
  comment.pullRequestReview?.state === 'PENDING';
/** GitHub reports the reason in lower case, such as `outdated` or `off-topic`. */
export const minimizedLabel = (comment: Pick<GitHubReviewComment, 'minimizedReason'>) => {
  const reason = comment.minimizedReason?.toLowerCase().replace(/_/g, '-');
  return reason ? `Hidden on GitHub as ${reason}` : 'Hidden on GitHub';
};
export interface GitHubReviewThread {
  id: string;
  path: string;
  line: number | null;
  startLine: number | null;
  diffSide: DiffSide;
  /** The side of `startLine`, for a range. Absent in older saved discussions. */
  startDiffSide?: DiffSide | null;
  /** The thread's lines where it was written (its first comment's). Absent in older saved discussions. */
  originalLine?: number | null;
  originalStartLine?: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  /** Who resolved the thread. Absent in older saved discussions; GitHub does not say when. */
  resolvedBy?: { login: string } | null;
  comments: GitHubReviewComment[];
  /** A write to the thread GitHub has not confirmed yet. See lib/optimistic-patches.ts. */
  sending?: 'comment' | 'resolving' | 'reopening';
}
export interface FeedbackReview extends GitHubReviewComment {
  state: string;
  submittedAt: string | null;
}
/** What happened on a PR besides comments and reviews, for the Feedback timeline. */
export type FeedbackEvent =
  | { kind: 'commit'; id: string; at: string; sha: string; message: string; author: string | null; url?: string }
  | { kind: 'force-push'; id: string; at: string; actor: string | null; before?: string; after?: string }
  | { kind: 'review-requested'; id: string; at: string; actor: string | null; reviewer: string }
  | { kind: 'merged' | 'closed' | 'reopened'; id: string; at: string; actor: string | null };
export interface PrFeedback {
  comments: GitHubReviewComment[];
  reviews: FeedbackReview[];
  requestedReviewers: string[];
  viewerCanUpdate: boolean;
  /** The conversation is locked: only collaborators can comment. Absent when not locked, and in older saved discussions. */
  locked?: boolean;
  /** On a locked conversation: the reader has write access to the repository, so can still comment. */
  viewerCanWrite?: boolean;
  state: string;
  /** The latest timeline events, oldest first. Absent in older saved discussions. */
  events?: FeedbackEvent[];
  /** GitHub has earlier events than `events` holds. */
  earlierEvents?: boolean;
}
export type FeedbackAction =
  | { prUrl: string; action: 'reply'; sourceId: string; body: string }
  /** A top-level comment on the PR's conversation, posted as written. */
  | { prUrl: string; action: 'comment'; body: string }
  | { prUrl: string; action: 'request-review'; reviewer: string }
  /** The Overview's Nudge (#390): request a requested or past reviewer's review again on your PR. */
  | { prUrl: string; action: 'nudge'; reviewer: string };
export interface GitHubReviewThreads {
  feedback?: PrFeedback;
  checkedAt?: number;
  /** A saved copy shown while GitHub is read again. */
  stale?: boolean;
  headSha: string;
  baseSha: string;
  threads: GitHubReviewThread[];
}
/** Whether a locked conversation keeps the reader from commenting or replying: only write access can. */
export const commentLocked = (feedback: Pick<PrFeedback, 'locked' | 'viewerCanWrite'> | undefined) =>
  !!feedback?.locked && !feedback.viewerCanWrite;
export const LOCKED_CONVERSATION = 'This conversation is locked. Only collaborators can comment.';
/** GitHub's text for a reply to conversation feedback. */
export const feedbackReplyBody = (sourceUrl: string, body: string) => `In reply to [this feedback](${sourceUrl}):\n\n${body}`;
export interface ReviewThreadAction {
  prUrl: string;
  threadId: string;
  action: 'reply' | 'resolve' | 'unresolve';
  body?: string;
}

/**
 * The rows an Explanation file block shows around its code (components/SlideView.tsx): its stack member's PR row in a
 * stack's topic, and the GitHub comments bar on a PR's file (ReviewFileDiscussion, first block only). For the blocks'
 * placeholder heights (lib/review-gap-hunks.ts estimateFileBlockHeight).
 */
export function fileBlockRows(review: ReviewGuide, filePath: string): { source: boolean; discussion: boolean } {
  return {
    source: review.snapshot?.subject.kind === 'stack' && !!sourceForPath(review, filePath).member,
    discussion: !!threadSource(review, filePath),
  };
}

export function threadSource(review: ReviewGuide, filePath: string) {
  const source = sourceForPath(review, filePath);
  // An unknown stack prefix must never fall back to the submission target PR.
  if ((review.snapshot?.subject.members.length ?? 0) > 1 && !source.member) return null;
  const prUrl = source.member?.url ?? review.prUrl;
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+\/?$/.test(prUrl)) return null;
  return {
    prUrl,
    path: source.path,
    headSha: source.member?.headSha ?? review.headSha,
    baseSha: source.member?.baseSha,
  };
}

/**
 * The revision a topic's file was written against, for its diff (ReviewDiffSource): its gaps and structure read the
 * after side Changes reads, and its parsed definitions are kept under that revision's key. Undefined without one.
 */
export function reviewDiffSource(review: ReviewGuide, filePath: string) {
  // A worktree's explanation (docs/local-work.md): its listing's revision, pinned to the bytes each file had then, so
  // its diffs read structure and since-viewed lines as Changes does. Comments stay GitHub's (threadSource).
  if (isWorktreeUrl(review.prUrl) && review.local && review.baseSha && review.headSha) {
    const blobSha = review.local.files.find((f) => f.path === filePath)?.blobSha;
    const changed = review.changedFiles?.find((f) => f.filename === filePath);
    const previous = changed?.previousFilename;
    // Bytes not pinned (an explanation saved before blobs were, or a file the listing could not hash): no source, so
    // the diff shows the lines it saved and never today's bytes under old hunks. A deleted file has no new bytes.
    if (!blobSha && changed?.status !== 'deleted') return undefined;
    return { url: review.prUrl, path: filePath, previousPath: previous, baseSha: review.baseSha, headSha: review.headSha, ...(blobSha ? { blobSha } : {}) };
  }
  const source = threadSource(review, filePath);
  const previous = review.changedFiles?.find((f) => f.filename === filePath)?.previousFilename;
  const baseSha = source?.baseSha ?? review.baseSha;
  if (!source || !baseSha || !source.headSha) return undefined;
  return {
    url: source.prUrl,
    path: source.path,
    previousPath: previous ? sourceForPath(review, previous).path : undefined,
    baseSha,
    headSha: source.headSha,
  };
}

/** Return a reason when current GitHub coordinates cannot safely label saved code. */
export function threadPlacementReason(
  thread: GitHubReviewThread,
  snapshot: Pick<GitHubReviewThreads, 'headSha' | 'baseSha'>,
  source: { headSha?: string; baseSha?: string },
  hunks: DiffHunk[],
  fileStatus?: FileMetadata['status']
): string | null {
  if (thread.isOutdated) return 'Outdated thread — GitHub no longer attaches it to the current diff.';
  if (source.headSha !== snapshot.headSha || (thread.diffSide === 'LEFT' && source.baseSha !== snapshot.baseSha))
    return 'The GitHub revision differs from this saved code, or its revision is unknown.';
  if (thread.line == null) return 'This thread has no current line in the diff.';
  if (
    !hunks.some((h) =>
      prepareReviewHunk(h, fileStatus)?.lines.some(
        (l) => (thread.diffSide === 'LEFT' ? l.baseLineNumber : l.headLineNumber) === thread.line
      )
    )
  )
    return 'This line is outside the code saved in this topic.';
  return null;
}

export interface ReviewCommentAction {
  prUrl: string;
  threadId: string;
  commentId: string;
  action: 'edit' | 'delete';
  body?: string;
}
export interface CreateReviewCommentRequest {
  prUrl: string;
  headSha: string;
  baseSha: string;
  baseBranch: string;
  path: string;
  line: number;
  startLine?: number;
  side: DiffSide;
  body: string;
}
