import type { Octokit } from '@octokit/rest';
import { githubCacheFor, githubRateLimit } from '../lib/github-client';
import { chunked, mapBounded } from '../lib/bounded';
import { aliasedGraphql } from '../lib/github-graphql-batch';
import { isCacheRecord } from '../lib/github-cache';
import { createGitHubWork, joinGitHubWork, type GitHubWork } from '../lib/github-scheduler';
import { commentLocked, feedbackReplyBody, LOCKED_CONVERSATION } from '../lib/review-threads';
import type {
  FeedbackEvent,
  GitHubReviewComment,
  PrFeedback,
  FeedbackReview,
  FeedbackAction,
  GitHubReviewThread,
  GitHubReviewThreads,
  ReviewThreadAction,
  ReviewCommentAction,
} from '../lib/review-threads';

const bodyFields = 'id body createdAt updatedAt url isMinimized minimizedReason author { __typename login avatarUrl }';
// `originalLine`, `originalStartLine` and `originalCommit`: where the comment was written, which its `diffHunk` shows. A
// suggestion's diff reads its target lines from there (lib/suggestions.ts `hunkTargetLines`).
const commentFields = `${bodyFields} viewerCanUpdate viewerCanDelete diffHunk originalLine originalStartLine originalCommit { oid } pullRequestReview { id state }`;
const reviewFields = `${bodyFields} state submittedAt`;
type ReviewRequest = { requestedReviewer: { login?: string } | null };
type Login = { login: string } | null;
/** One node of `timelineItems`: commits, force-pushes, review requests, and merge, close and reopen events. */
type TimelineNode =
  | { __typename: 'PullRequestCommit'; id: string; commit: { oid: string; messageHeadline: string; committedDate: string; url?: string; author: { name: string | null; user: Login } | null } }
  | { __typename: 'HeadRefForcePushedEvent'; id: string; createdAt: string; actor: Login; beforeCommit: { oid: string } | null; afterCommit: { oid: string } | null }
  | { __typename: 'ReviewRequestedEvent'; id: string; createdAt: string; actor: Login; requestedReviewer: { login?: string; name?: string } | null }
  | { __typename: 'MergedEvent' | 'ClosedEvent' | 'ReopenedEvent'; id: string; createdAt: string; actor: Login };
const timelineFields = `timelineItems(last:100,itemTypes:[PULL_REQUEST_COMMIT,HEAD_REF_FORCE_PUSHED_EVENT,REVIEW_REQUESTED_EVENT,MERGED_EVENT,CLOSED_EVENT,REOPENED_EVENT]) { pageInfo { hasPreviousPage } nodes { __typename ... on PullRequestCommit { id commit { oid messageHeadline committedDate url author { name user { login } } } } ... on HeadRefForcePushedEvent { id createdAt actor { login } beforeCommit { oid } afterCommit { oid } } ... on ReviewRequestedEvent { id createdAt actor { login } requestedReviewer { ... on User { login } ... on Team { name } } } ... on MergedEvent { id createdAt actor { login } } ... on ClosedEvent { id createdAt actor { login } } ... on ReopenedEvent { id createdAt actor { login } } } }`;
/** GitHub's timeline nodes as Feedback events; unknown kinds are skipped. */
export function feedbackEvents(nodes: TimelineNode[]): FeedbackEvent[] {
  return nodes.flatMap((node): FeedbackEvent[] => {
    switch (node.__typename) {
      case 'PullRequestCommit':
        return [{ kind: 'commit', id: node.id, at: node.commit.committedDate, sha: node.commit.oid, message: node.commit.messageHeadline, author: node.commit.author?.user?.login ?? node.commit.author?.name ?? null, url: node.commit.url }];
      case 'HeadRefForcePushedEvent':
        return [{ kind: 'force-push', id: node.id, at: node.createdAt, actor: node.actor?.login ?? null, before: node.beforeCommit?.oid, after: node.afterCommit?.oid }];
      case 'ReviewRequestedEvent': {
        const reviewer = node.requestedReviewer?.login ?? node.requestedReviewer?.name;
        return reviewer ? [{ kind: 'review-requested', id: node.id, at: node.createdAt, actor: node.actor?.login ?? null, reviewer }] : [];
      }
      case 'MergedEvent':
      case 'ClosedEvent':
      case 'ReopenedEvent':
        return [{ kind: node.__typename === 'MergedEvent' ? 'merged' : node.__typename === 'ClosedEvent' ? 'closed' : 'reopened', id: node.id, at: node.createdAt, actor: node.actor?.login ?? null }];
      default:
        return [];
    }
  });
}
interface FeedbackPage {
  comments?: Page<GitHubReviewComment>;
  reviews?: Page<FeedbackReview>;
  reviewRequests?: Page<ReviewRequest>;
  timelineItems?: { nodes: TimelineNode[]; pageInfo: { hasPreviousPage: boolean } };
  viewerCanUpdate?: boolean;
  locked?: boolean;
  /** The repository's `viewerPermission`, folded in from the first page's read. */
  viewerPermission?: string | null;
  state?: string;
}
const pageFields = 'pageInfo { hasNextPage endCursor }';
const threadFields = `id path line startLine originalLine originalStartLine diffSide startDiffSide isResolved isOutdated viewerCanResolve viewerCanUnresolve resolvedBy { login } comments(first:20) { nodes { ${commentFields} } ${pageFields} }`;
interface Page<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}
const requestedReviewerFields = 'requestedReviewer { ... on User { login } }';
/** The first page of a PR's discussion. `include` limits the feedback summary to the first page of a paginated read. */
const pullFields = (include: string, after: string) =>
  `headRefOid baseRefOid viewerCanUpdate locked state comments(first:50)${include} { nodes { ${bodyFields} } ${pageFields} } reviews(first:50)${include} { nodes { ${reviewFields} } ${pageFields} } reviewRequests(first:100)${include} { nodes { ${requestedReviewerFields} } ${pageFields} } ${timelineFields.replace(') {', `)${include} {`)} reviewThreads(first:50${after}) { nodes { ${threadFields} } ${pageFields} }`;
function feedbackOf(
  pr: FeedbackPage,
  comments: GitHubReviewComment[],
  reviews: FeedbackReview[],
  requests: ReviewRequest[]
): PrFeedback {
  return {
    comments,
    reviews,
    requestedReviewers: requests.flatMap((r) => (r.requestedReviewer?.login ? [r.requestedReviewer.login] : [])),
    viewerCanUpdate: pr.viewerCanUpdate === true,
    // Only people with write access can comment on a locked conversation; a PR author may lack it.
    ...(pr.locked === true
      ? { locked: true, viewerCanWrite: ['ADMIN', 'MAINTAIN', 'WRITE'].includes(pr.viewerPermission ?? '') }
      : {}),
    state: pr.state ?? 'OPEN',
    ...(pr.timelineItems
      ? { events: feedbackEvents(pr.timelineItems.nodes), earlierEvents: pr.timelineItems.pageInfo.hasPreviousPage }
      : {}),
  };
}
type ThreadNode = Omit<GitHubReviewThread, 'comments'> & { comments: Page<GitHubReviewComment> };
interface Pull extends FeedbackPage {
  headRefOid: string;
  baseRefOid: string;
  reviewThreads: Page<ThreadNode>;
}
/** A refused comment, in words, with a stable `code` for callers and tests. */
const commentFailure = (code: string, message: string) => Object.assign(new Error(message), { code });
/**
 * GitHub's refusal of a conversation comment, in words. A rate limit keeps its own message (`githubRateLimit`), and a
 * 403 for SAML single sign-on keeps GitHub's, which says which organization to authorize. Other errors pass through.
 */
export function commentError(error: unknown): unknown {
  const e = error as { status?: unknown; message?: string; response?: { headers?: Record<string, unknown> } } | null;
  const status = e?.status;
  const limited = githubRateLimit(error);
  if (limited) return limited;
  if (status === 403 && (e?.response?.headers?.['x-github-sso'] || /\bSAML\b|single sign-on/i.test(e?.message ?? '')))
    return error;
  if (status === 403)
    return commentFailure('comment-forbidden', 'GitHub refused the comment: your account cannot comment on this PR, or its conversation is locked.');
  if (status === 404) return commentFailure('pr-not-found', 'GitHub could not find this PR, or your account cannot see it.');
  // GitHub's own reason for a 422 says what it refused; the generic text is only for an answer without one.
  if (status === 422)
    return e?.message?.trim()
      ? error
      : commentFailure('comment-invalid', 'GitHub refused the comment. The conversation may be locked, or the text is not valid.');
  return error;
}
/** A saved discussion older than this is never shown; the PR waits for GitHub instead. */
export const REVIEW_THREADS_MAX_STALE_MS = 24 * 60 * 60_000;
interface Entry {
  value?: GitHubReviewThreads;
  expires: number;
  /** Shared by revalidation, explicit refresh and sync, so an interactive caller promotes it. */
  pending?: GitHubWork<GitHubReviewThreads>;
  version?: number;
}
/** The top-level `url` lets a scoped GitHub write mark this record stale. Older records have none. */
interface SavedThreads {
  url?: string;
  value: GitHubReviewThreads;
  expires: number;
}
function isSavedThreads(value: unknown): value is SavedThreads {
  return (
    isCacheRecord(value) &&
    (value.url === undefined || typeof value.url === 'string') &&
    typeof value.expires === 'number' &&
    Number.isFinite(value.expires) &&
    isCacheRecord(value.value) &&
    typeof value.value.headSha === 'string' &&
    typeof value.value.baseSha === 'string' &&
    Array.isArray(value.value.threads) &&
    value.value.threads.every(
      (t: unknown) =>
        isCacheRecord(t) &&
        typeof t.id === 'string' &&
        typeof t.path === 'string' &&
        (t.line === null || (typeof t.line === 'number' && Number.isSafeInteger(t.line))) &&
        (t.startLine === null || (typeof t.startLine === 'number' && Number.isSafeInteger(t.startLine))) &&
        (t.diffSide === 'LEFT' || t.diffSide === 'RIGHT') &&
        typeof t.isResolved === 'boolean' &&
        typeof t.isOutdated === 'boolean' &&
        typeof t.viewerCanResolve === 'boolean' &&
        typeof t.viewerCanUnresolve === 'boolean' &&
        Array.isArray(t.comments) &&
        t.comments.every(
          (c: unknown) =>
            isCacheRecord(c) &&
            typeof c.id === 'string' &&
            typeof c.body === 'string' &&
            typeof c.url === 'string' &&
            typeof c.createdAt === 'string' &&
            (c.author === null ||
              (isCacheRecord(c.author) && typeof c.author.login === 'string' && typeof c.author.avatarUrl === 'string'))
        )
    )
  );
}

function parseUrl(url: string) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/.exec(url);
  if (!match) throw new Error('A GitHub pull request URL is required.');
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}
async function graphql<T>(client: Octokit, query: string, variables: Record<string, unknown>): Promise<T> {
  const response = await client.request('POST /graphql', { query, variables });
  const result = response.data as { data?: T; errors?: { message: string }[] };
  if (result.errors?.length) throw new Error(result.errors.map((e) => e.message).join('\n'));
  if (!result.data) throw new Error('GitHub returned no review discussion data.');
  return result.data;
}
/** One discussion read: the revision every page must match, and whether a failed side stopped the other. */
interface ThreadRead {
  revision: Pick<GitHubReviewThreads, 'headSha' | 'baseSha'>;
  stopped: boolean;
}
/** Long review threads whose next reply page shares one aliased `node(id:)` query. */
const THREADS_PER_QUERY = 25;
function nextCursor<T>(page: Page<T>, previous: string | null) {
  if (!page.pageInfo.hasNextPage) return null;
  const next = page.pageInfo.endCursor;
  if (!next || next === previous) throw new Error('GitHub could not load the remaining discussion pages.');
  return next;
}

/** Cache by authenticated client and PR. Reads share in-flight work; writes are never replayed. */
export function createReviewThreadService(now = Date.now) {
  const caches = new WeakMap<Octokit, Map<string, Entry>>();
  function cacheFor(client: Octokit) {
    let cache = caches.get(client);
    if (!cache) {
      cache = new Map();
      caches.set(client, cache);
    }
    return cache;
  }
  /** The saved discussion `list` may answer with, without a request: on disk for under a minute, or in memory. */
  function freshCopy(client: Octokit, prUrl: string): GitHubReviewThreads | undefined {
    const entry = cacheFor(client).get(prUrl);
    const persistent = githubCacheFor(client);
    const saved = persistent?.get(`review-threads:${prUrl}`, isSavedThreads);
    if (saved && !saved.revalidate && saved.value.expires > now() && saved.value.expires <= now() + 60_000)
      return saved.value.value;
    if (entry?.value && entry.expires > now() && (!persistent || entry.version === persistent.version())) return entry.value;
  }
  /**
   * The rest of the feedback summary. Each request reads the next page of every list that still has one, as fields
   * of one query, so the slowest list sets the number of requests. Every page carries the PR's head commit, which
   * must match the first page's. `read.stopped` ends the loop before its next request once the thread pages failed.
   */
  async function fetchFeedback(
    client: Octokit,
    variables: ReturnType<typeof parseUrl>,
    pr: FeedbackPage & Required<Pick<FeedbackPage, 'comments' | 'reviews' | 'reviewRequests'>>,
    read: ThreadRead
  ) {
    const lists = [
      { field: 'comments', fields: bodyFields, first: pr.comments },
      { field: 'reviews', fields: reviewFields, first: pr.reviews },
      { field: 'reviewRequests', fields: requestedReviewerFields, first: pr.reviewRequests },
    ].map((list) => ({ ...list, all: [...list.first.nodes] as unknown[], after: nextCursor<unknown>(list.first, null), visited: new Set<string>() }));
    for (let open = lists.filter((l) => l.after); open.length; open = lists.filter((l) => l.after)) {
      for (const list of open) {
        if (list.visited.has(list.after as string)) throw new Error('GitHub repeated a feedback page. Refresh to try again.');
        list.visited.add(list.after as string);
      }
      if (read.stopped) throw new Error('The discussion read stopped.');
      const more = await graphql<{
        repository: { pullRequest: (Record<string, Page<unknown> | undefined> & Partial<Pick<Pull, 'headRefOid'>>) | null } | null;
      }>(
        client,
        `query FeedbackPage($owner:String!,$repo:String!,$number:Int!) { rateLimit { cost } repository(owner:$owner,name:$repo) { pullRequest(number:$number) { headRefOid ${open
          .map((l) => `${l.field}(first:100,after:${JSON.stringify(l.after)}) { nodes { ${l.fields} } ${pageFields} }`)
          .join(' ')} } } }`,
        variables
      );
      const current = more.repository?.pullRequest;
      if (!current) throw new Error('Some feedback is unavailable. Refresh to try again.');
      // Comments, reviews and review requests do not depend on the base, so only a push to the head fails them.
      if (current.headRefOid !== read.revision.headSha)
        throw new Error('The PR changed while loading discussions. Refresh comments to try again.');
      for (const list of open) {
        const page = more.repository?.pullRequest?.[list.field];
        if (!page) throw new Error('Some feedback is unavailable. Refresh to try again.');
        list.all.push(...page.nodes);
        list.after = nextCursor(page, list.after);
      }
    }
    const [comments, reviews, requests] = lists.map((l) => l.all);
    return feedbackOf(pr, comments as GitHubReviewComment[], reviews as FeedbackReview[], requests as ReviewRequest[]);
  }
  async function fetchThreads(client: Octokit, prUrl: string): Promise<GitHubReviewThreads> {
    const variables = parseUrl(prUrl);
    const page = (cursor: string | null) =>
      graphql<{ repository: { pullRequest: Pull | null; viewerPermission?: string | null } | null }>(
        client,
        `query ReviewThreads($owner:String!,$repo:String!,$number:Int!,$cursor:String,$summary:Boolean!) { rateLimit { cost } repository(owner:$owner,name:$repo) { viewerPermission @include(if:$summary) pullRequest(number:$number) { ${pullFields(' @include(if:$summary)', ',after:$cursor')} } } }`,
        { ...variables, cursor, summary: cursor === null }
      ).then((data) => {
        const pr = data.repository?.pullRequest;
        if (!pr) throw new Error('This PR is unavailable or your account cannot read it.');
        return cursor === null ? { ...pr, viewerPermission: data.repository?.viewerPermission } : pr;
      });
    const first = await page(null);
    const revision = { headSha: first.headRefOid, baseSha: first.baseRefOid };
    // The thread pages and the feedback pages run at the same time. The first failure stops the other side's requests.
    const read: ThreadRead = { revision, stopped: false };
    async function fetchAllThreads() {
      const replies: { thread: ThreadNode; all: GitHubReviewComment[]; after: string | null }[] = [];
      for (let pr: Pull | undefined = first, cursor: string | null = null; pr; ) {
        if (revision.headSha !== pr.headRefOid || revision.baseSha !== pr.baseRefOid)
          throw new Error('The PR changed while loading discussions. Refresh comments to try again.');
        for (const thread of pr.reviewThreads.nodes)
          replies.push({ thread, all: [...thread.comments.nodes], after: nextCursor(thread.comments, null) });
        cursor = nextCursor(pr.reviewThreads, cursor);
        if (cursor && read.stopped) throw new Error('The discussion read stopped.');
        pr = cursor ? await page(cursor) : undefined;
      }
      // Every long thread, from every thread page, reads its next reply page in one aliased query, 25 threads each.
      for (let open = replies.filter((r) => r.after); open.length; open = replies.filter((r) => r.after)) {
        for (const batch of chunked(open, THREADS_PER_QUERY)) {
          if (read.stopped) throw new Error('The discussion read stopped.');
          const more = await graphql<
            Record<string, { comments: Page<GitHubReviewComment> } | null> & {
              pr?: { pullRequest: Pick<Pull, 'headRefOid' | 'baseRefOid'> | null } | null;
            }
          >(
            client,
            // The PR's revision rides along, so a push while the replies load fails the read like a thread page would.
            `query ThreadReplies($owner:String!,$repo:String!,$number:Int!) { rateLimit { cost } pr: repository(owner:$owner,name:$repo) { pullRequest(number:$number) { headRefOid baseRefOid } } ${batch
              .map(
                (r, j) =>
                  `t${j}: node(id:${JSON.stringify(r.thread.id)}) { ... on PullRequestReviewThread { comments(first:100,after:${JSON.stringify(r.after)}) { nodes { ${commentFields} } ${pageFields} } } }`
              )
              .join(' ')} }`,
            variables
          );
          const current = more.pr?.pullRequest;
          if (!current) throw new Error('This PR is unavailable or your account cannot read it.');
          if (current.headRefOid !== revision.headSha || current.baseRefOid !== revision.baseSha)
            throw new Error('The PR changed while loading discussions. Refresh comments to try again.');
          for (const [j, r] of batch.entries()) {
            const node = more[`t${j}`];
            if (!node) throw new Error('This discussion is no longer available. Refresh comments.');
            r.all.push(...node.comments.nodes);
            r.after = nextCursor(node.comments, r.after);
          }
        }
      }
      return replies.map(({ thread, all }): GitHubReviewThread => ({ ...thread, comments: all }));
    }
    const { comments, reviews, reviewRequests } = first;
    // The feedback pages and the thread pages are independent, so they load at the same time.
    const stop = (error: unknown): never => {
      read.stopped = true;
      throw error;
    };
    const [threads, feedback] = await Promise.all([
      fetchAllThreads().catch(stop),
      comments && reviews && reviewRequests
        ? fetchFeedback(client, variables, { ...first, comments, reviews, reviewRequests }, read).catch(stop)
        : undefined,
    ]);
    return { ...revision, threads, checkedAt: now(), ...(feedback ? { feedback } : {}) };
  }
  /** Keeps the discussion in memory and on disk, unless a write or account change happened since `version`. */
  function remember(client: Octokit, prUrl: string, entry: Entry, result: GitHubReviewThreads, version: number | undefined) {
    const cache = cacheFor(client);
    const persistent = githubCacheFor(client);
    entry.value = result;
    entry.expires = now() + 60_000;
    entry.version = version;
    if (persistent?.version() === version)
      persistent?.set(`review-threads:${prUrl}`, { url: prUrl, value: result, expires: entry.expires } satisfies SavedThreads);
    while (cache.size > 50) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  const service = {
    invalidate(client: Octokit, prUrl: string) {
      cacheFor(client).delete(prUrl);
      githubCacheFor(client)?.delete(`review-threads:${prUrl}`);
    },
    /** Deletes a top-level PR comment by id (Share link's comment, from Settings › Shared links). Gone is done. */
    async deleteIssueComment(client: Octokit, prUrl: string, commentId: number): Promise<void> {
      const { owner, repo } = parseUrl(prUrl);
      if (!Number.isSafeInteger(commentId) || commentId <= 0) throw new Error('This is not a GitHub comment.');
      try {
        await client.issues.deleteComment({ owner, repo, comment_id: commentId });
      } catch (error) {
        if ((error as { status?: number }).status !== 404) throw commentError(error);
      }
      service.markStale(client, prUrl);
    },
    async comment(client: Octokit, req: ReviewCommentAction): Promise<GitHubReviewThread> {
      parseUrl(req.prUrl);
      if (!['edit', 'delete'].includes(req.action)) throw new Error('Unknown comment action.');
      const snapshot = await service.list(client, req.prUrl);
      const thread = snapshot.threads.find((t) => t.id === req.threadId);
      const comment = thread?.comments.find((c) => c.id === req.commentId);
      if (!thread || !comment) throw new Error('This comment does not belong to the selected PR. Refresh comments.');
      if (req.action === 'edit') {
        if (!comment.viewerCanUpdate) throw new Error('Your account cannot edit this comment.');
        const body = req.body?.trim();
        if (!body || body.length > 65536) throw new Error('Enter a comment of at most 65,536 characters.');
        const result = await graphql<{
          updatePullRequestReviewComment: { pullRequestReviewComment: GitHubReviewComment };
        }>(
          client,
          `mutation EditReviewComment($id:ID!,$body:String!) { updatePullRequestReviewComment(input:{pullRequestReviewCommentId:$id,body:$body}) { pullRequestReviewComment { ${commentFields} } } }`,
          { id: comment.id, body }
        );
        thread.comments = thread.comments.map((c) =>
          c.id === comment.id ? result.updatePullRequestReviewComment.pullRequestReviewComment : c
        );
      } else {
        if (!comment.viewerCanDelete) throw new Error('Your account cannot delete this comment.');
        await graphql(
          client,
          'mutation DeleteReviewComment($id:ID!) { deletePullRequestReviewComment(input:{id:$id}) { clientMutationId } }',
          { id: comment.id }
        );
        thread.comments = thread.comments.filter((c) => c.id !== comment.id);
      }
      service.markStale(client, req.prUrl);
      return thread;
    },
    /**
     * Local data only. The last discussion, past its 60-second freshness, while no write has
     * marked it stale and it is under 24 hours old. Writes never use this.
     */
    stale(client: Octokit, prUrl: string): GitHubReviewThreads | undefined {
      const persistent = githubCacheFor(client);
      const servable = (value: GitHubReviewThreads) => {
        const age = now() - (value.checkedAt ?? Number.NaN);
        return age >= 0 && age < REVIEW_THREADS_MAX_STALE_MS;
      };
      const saved = persistent?.get(`review-threads:${prUrl}`, isSavedThreads);
      if (saved && !saved.revalidate && servable(saved.value.value)) return saved.value.value;
      const entry = cacheFor(client).get(prUrl);
      if (entry?.value && (!persistent || entry.version === persistent.version()) && servable(entry.value))
        return structuredClone(entry.value);
    },
    /**
     * Local data only, for the queue's unresolved-thread count. The last discussion while it is under 24
     * hours old. A copy that new activity or a write marked stale is still returned, with `stale: true`,
     * so the count keeps its last known value until the next read replaces it.
     */
    latest(client: Octokit, prUrl: string): GitHubReviewThreads | undefined {
      const servable = (value: GitHubReviewThreads) => {
        const age = now() - (value.checkedAt ?? Number.NaN);
        return age >= 0 && age < REVIEW_THREADS_MAX_STALE_MS;
      };
      const persistent = githubCacheFor(client);
      const saved = persistent?.get(`review-threads:${prUrl}`, isSavedThreads);
      const entry = cacheFor(client).get(prUrl);
      const memory = entry?.value && servable(entry.value) ? entry : undefined;
      if (saved && servable(saved.value.value) && (saved.value.value.checkedAt ?? 0) >= (memory?.value?.checkedAt ?? 0))
        return saved.revalidate ? { ...saved.value.value, stale: true } : saved.value.value;
      if (memory?.value) return memory.expires > 0 ? memory.value : { ...memory.value, stale: true };
    },
    /**
     * New activity: the saved discussion is out of date, but its threads are still the best local evidence.
     * Marks it for revalidation instead of deleting it. A read in flight may predate the activity, so it is
     * not saved.
     */
    markStale(client: Octokit, prUrl: string) {
      const cache = cacheFor(client);
      const entry = cache.get(prUrl);
      const persistent = githubCacheFor(client);
      if (persistent) {
        cache.delete(prUrl);
        const key = `review-threads:${prUrl}`;
        // Older records have no `url` to match, so they cannot be marked and are deleted as before.
        if (persistent.get(key, isSavedThreads)?.value.url === undefined) persistent.delete(key);
        else persistent.invalidate((value) => isCacheRecord(value) && value.url === prUrl);
      } else if (entry?.value) cache.set(prUrl, { value: entry.value, expires: 0 });
      else cache.delete(prUrl);
    },
    cached(client: Octokit, prUrl: string): GitHubReviewThreads | undefined {
      return (
        githubCacheFor(client)?.get(`review-threads:${prUrl}`, isSavedThreads)?.value.value ??
        cacheFor(client).get(prUrl)?.value
      );
    },
    async list(client: Octokit, prUrl: string, refresh = false): Promise<GitHubReviewThreads> {
      parseUrl(prUrl);
      const cache = cacheFor(client);
      let entry = cache.get(prUrl);
      if (entry?.pending) return structuredClone(await joinGitHubWork(entry.pending));
      const persistent = githubCacheFor(client);
      const version = persistent?.version();
      if (!refresh) {
        // Callers such as `act` and `comment` edit the result. The cached value is frozen and shared.
        const fresh = freshCopy(client, prUrl);
        if (fresh) return structuredClone(fresh);
      }
      entry = { expires: 0 };
      cache.set(prUrl, entry);
      const current = entry;
      current.pending = createGitHubWork(() => fetchThreads(client, prUrl));
      try {
        const result = await current.pending.promise;
        if (cache.get(prUrl) === current) remember(client, prUrl, current, result, version);
        return structuredClone(result);
      } finally {
        current.pending = undefined;
        if (!current.value && cache.get(prUrl) === current) cache.delete(prUrl);
      }
    },
    /**
     * `list` for many PRs. The ones that need a read share GraphQL preloads of five PRs each, two at once; `list` then
     * answers from them, and reads by itself only a PR a preload could not save completely. Each PR settles alone,
     * in request order. A preload group that hits a rate limit fails its own PRs with that limit; the other groups
     * still answer.
     */
    async listMany(client: Octokit, prUrls: string[], refresh = false): Promise<PromiseSettledResult<GitHubReviewThreads>[]> {
      const unique = [...new Set(prUrls)];
      const stale = refresh ? unique : unique.filter((url) => !service.fresh(client, url));
      const saved = new Set<string>();
      const limited = new Map<string, unknown>();
      await mapBounded(
        chunked(stale, 5).filter((group) => group.length > 1),
        2,
        async (group) => {
          try {
            for (const url of (await service.preload(client, group)).saved) saved.add(url);
          } catch (error) {
            // A PR with a read in flight was left out of the preload; it joins that read through `list`.
            if (githubRateLimit(error)) for (const url of group) if (!cacheFor(client).get(url)?.pending) limited.set(url, error);
            // Otherwise each PR of this group reads its own discussion below.
          }
        }
      );
      return Promise.allSettled(
        prUrls.map((url) =>
          limited.has(url) ? Promise.reject(limited.get(url) as Error) : service.list(client, url, refresh && !saved.has(url))
        )
      );
    },
    /** Local data only. Whether `list` without `refresh` would answer without a request: a fresh copy, or a read in flight. */
    fresh(client: Octokit, prUrl: string) {
      return !!cacheFor(client).get(prUrl)?.pending || !!freshCopy(client, prUrl);
    },
    /** Local data only. The saved record's identity and age, for deciding whether to refresh it. */
    saved(client: Octokit, prUrl: string) {
      const saved = githubCacheFor(client)?.get(`review-threads:${prUrl}`, isSavedThreads);
      const value = saved?.value.value;
      if (!saved || typeof value?.checkedAt !== 'number') return;
      return { headSha: value.headSha, baseSha: value.baseSha, checkedAt: value.checkedAt, revalidate: saved.revalidate };
    },
    /**
     * Saves the discussions of up to five PRs from one query, exactly as `list` would. A PR with more
     * than one page of threads, replies or feedback is reported as incomplete and nothing is saved for it.
     * PRs with a read in flight are left to that read.
     */
    async preload(client: Octokit, prUrls: string[]): Promise<{ saved: string[]; incomplete: string[] }> {
      if (prUrls.length > 5) throw new Error('Preload at most five PR discussions.');
      const cache = cacheFor(client);
      const targets = [...new Set(prUrls)]
        .map((url) => ({ url, ...parseUrl(url) }))
        .filter(({ url }) => !cache.get(url)?.pending);
      if (!targets.length) return { saved: [], incomplete: [] };
      const persistent = githubCacheFor(client);
      const version = persistent?.version();
      const checkedAt = now();
      const query = `query { rateLimit { cost } ${targets
        .map(
          ({ owner, repo, number }, i) =>
            `p${i}: repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(repo)}) { viewerPermission pullRequest(number:${number}) { ${pullFields('', '')} } }`
        )
        .join(' ')} }`;
      // A PR with an error under its alias is left to its own read.
      const answer = await aliasedGraphql<Record<string, { pullRequest: Pull | null; viewerPermission?: string | null } | null>>(client, query);
      const saved: string[] = [];
      const incomplete: string[] = [];
      for (const [i, { url }] of targets.entries()) {
        const found = answer.failed(`p${i}`) ? undefined : answer.data[`p${i}`];
        const pr = found?.pullRequest ? { ...found.pullRequest, viewerPermission: found.viewerPermission } : undefined;
        if (!pr?.comments || !pr.reviews || !pr.reviewRequests) continue;
        if (
          [pr.comments, pr.reviews, pr.reviewRequests, pr.reviewThreads].some((page) => page.pageInfo.hasNextPage) ||
          pr.reviewThreads.nodes.some((thread) => thread.comments.pageInfo.hasNextPage)
        ) {
          incomplete.push(url);
          continue;
        }
        const value: GitHubReviewThreads = {
          headSha: pr.headRefOid,
          baseSha: pr.baseRefOid,
          threads: pr.reviewThreads.nodes.map((thread) => ({ ...thread, comments: thread.comments.nodes })),
          checkedAt,
          feedback: feedbackOf(pr, pr.comments.nodes, pr.reviews.nodes, pr.reviewRequests.nodes),
        };
        // A read that started or finished meanwhile, or a write during this query, wins.
        const existing = cache.get(url);
        if (existing?.pending || (existing?.value?.checkedAt ?? 0) > checkedAt) continue;
        if ((service.saved(client, url)?.checkedAt ?? 0) > checkedAt) continue;
        if (persistent?.version() !== version) continue;
        const entry: Entry = { expires: 0 };
        cache.delete(url);
        cache.set(url, entry);
        remember(client, url, entry, value, version);
        saved.push(url);
      }
      return { saved, incomplete };
    },
    /** A top-level comment answers with GitHub's id for it (Share link keeps it, so Delete can delete the comment). */
    async feedbackAction(client: Octokit, req: FeedbackAction): Promise<{ commentId?: number }> {
      let commentId: number | undefined;
      const { owner, repo, number: pull_number } = parseUrl(req.prUrl);
      // IPC payloads are runtime inputs even when the preload types are narrow.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (req.action !== 'reply' && req.action !== 'comment' && req.action !== 'request-review' && req.action !== 'nudge')
        throw new Error('Unknown feedback action.');
      if ((req.action === 'request-review' || req.action === 'nudge') && (typeof req.reviewer !== 'string' || !/^[A-Za-z0-9][\w-]{0,38}$/.test(req.reviewer)))
        throw new Error('Choose a GitHub user to request a review from.');
      // Refresh mutable permissions/review state before a write; never replay the write.
      const snapshot = await service.list(client, req.prUrl, true);
      const feedback = snapshot.feedback;
      if (!feedback) throw new Error('Feedback is incomplete. Refresh and try again.');
      if (req.action === 'reply') {
        const source = [...feedback.comments, ...feedback.reviews].find((c) => c.id === req.sourceId);
        if (!source) throw new Error('This feedback does not belong to the selected PR. Refresh feedback.');
        const body = typeof req.body === 'string' ? req.body.trim() : '';
        if (!body || body.length > 65000) throw new Error('Enter a reply of at most 65,000 characters.');
        const url = new URL(source.url);
        if (`${url.origin}${url.pathname}` !== req.prUrl.replace(/\/$/, ''))
          throw new Error('The feedback source URL is invalid.');
        if (commentLocked(feedback)) throw commentFailure('conversation-locked', LOCKED_CONVERSATION);
        try {
          await client.issues.createComment({
            owner,
            repo,
            issue_number: pull_number,
            body: feedbackReplyBody(source.url, body),
          });
        } catch (error) {
          throw commentError(error);
        }
      } else if (req.action === 'comment') {
        // A top-level comment on the conversation, posted as written.
        const body = typeof req.body === 'string' ? req.body.trim() : '';
        if (!body || body.length > 65000) throw commentFailure('comment-length', 'Enter a comment of at most 65,000 characters.');
        if (commentLocked(feedback)) throw commentFailure('conversation-locked', LOCKED_CONVERSATION);
        try {
          commentId = (await client.issues.createComment({ owner, repo, issue_number: pull_number, body })).data.id;
        } catch (error) {
          throw commentError(error);
        }
      } else if (req.action === 'nudge') {
        if (!feedback.viewerCanUpdate || feedback.state !== 'OPEN')
          throw new Error('Your account cannot request a review on this PR.');
        const reviewer = req.reviewer.toLowerCase();
        const known =
          feedback.requestedReviewers.some((login) => login.toLowerCase() === reviewer) ||
          feedback.reviews.some((review) => review.author?.login.toLowerCase() === reviewer);
        if (!known) throw new Error(`${req.reviewer} is not a reviewer of this PR any more. Refresh the Overview.`);
        // GitHub sends the reviewer a new request, also when one is pending.
        await client.pulls.requestReviewers({ owner, repo, pull_number, reviewers: [req.reviewer] });
      } else {
        if (!feedback.viewerCanUpdate || feedback.state !== 'OPEN')
          throw new Error('Your account cannot request a review on this PR.');
        const latest = feedback.reviews
          .filter((r) => r.author?.login.toLowerCase() === req.reviewer.toLowerCase() && r.state !== 'PENDING')
          .sort((a, b) => (b.submittedAt ?? b.createdAt).localeCompare(a.submittedAt ?? a.createdAt))
          .at(0);
        if (latest?.state !== 'CHANGES_REQUESTED')
          throw new Error('This reviewer no longer has a changes-requested review. Refresh feedback.');
        if (feedback.requestedReviewers.some((login) => login.toLowerCase() === req.reviewer.toLowerCase())) return {};
        await client.pulls.requestReviewers({ owner, repo, pull_number, reviewers: [req.reviewer] });
      }
      service.markStale(client, req.prUrl);
      return commentId === undefined ? {} : { commentId };
    },
    async act(client: Octokit, req: ReviewThreadAction): Promise<GitHubReviewThread> {
      parseUrl(req.prUrl);
      if (!['reply', 'resolve', 'unresolve'].includes(req.action)) throw new Error('Unknown discussion action.');
      const snapshot = await service.list(client, req.prUrl);
      const thread = snapshot.threads.find((t) => t.id === req.threadId);
      if (!thread) throw new Error('This thread does not belong to the selected PR. Refresh comments.');
      if (req.action === 'reply') {
        const body = req.body?.trim();
        if (!body || body.length > 65536) throw new Error('Enter a reply of at most 65,536 characters.');
        const result = await graphql<{ addPullRequestReviewThreadReply: { comment: GitHubReviewComment } }>(
          client,
          `mutation ReplyToThread($id:ID!,$body:String!) { addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}) { comment { ${commentFields} } } }`,
          { id: thread.id, body }
        );
        thread.comments.push(result.addPullRequestReviewThreadReply.comment);
      } else {
        if (req.action === 'resolve' ? !thread.viewerCanResolve : !thread.viewerCanUnresolve)
          throw new Error('Your account cannot change this thread’s resolution.');
        const field = req.action === 'resolve' ? 'resolveReviewThread' : 'unresolveReviewThread';
        const result = await graphql<
          Record<string, { thread: Pick<GitHubReviewThread, 'isResolved' | 'viewerCanResolve' | 'viewerCanUnresolve'> }>
        >(
          client,
          `mutation ResolveThread($id:ID!) { ${field}(input:{threadId:$id}) { thread { isResolved viewerCanResolve viewerCanUnresolve } } }`,
          { id: thread.id }
        );
        Object.assign(thread, result[field].thread);
      }
      service.markStale(client, req.prUrl);
      return thread;
    },
  };
  return service;
}
