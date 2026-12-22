import type { Octokit } from '@octokit/rest';
import {
  GITHUB_BODY_CHARACTERS,
  GITHUB_ITEM_LIMIT,
  FILE_BYTE_LIMIT,
  type BlameRange,
  type DiscussionComment,
  type GhBlameResult,
  type GhFileResult,
  type GhHistoryResult,
  type GhIssueResult,
  type GhPrDiscussionResult,
  type GhRelatedPrsResult,
  type HistoryCommit,
  type RelatedPr,
  type ResearchGitHubToolName,
  type ResearchRunSpec,
  type ResearchLocation,
  type ReviewThread,
} from '../lib/research-tools-types';
import { ResearchToolError, numberedLines, pinnedRev, repoPath } from '../lib/research-tools';

/**
 * Research's GitHub reads (gh_*), made by the main process with the signed-in token. The MCP server and the model
 * never see the token: they get these results over the research channel (src/research-service.ts). Every read is
 * read-only and capped.
 */

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const fail = (message: string): never => {
  throw new ResearchToolError(message);
};
const clip = (text: string | null | undefined, limit = GITHUB_BODY_CHARACTERS) => {
  const value = text ?? '';
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
};
const inputObject = (input: unknown): Record<string, unknown> =>
  input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
const split = (repo: string) => {
  const [owner, name] = repo.split('/');
  return { owner, repo: name };
};
const status = (error: unknown) => (error as { status?: unknown } | null)?.status;

interface Author {
  login?: string;
}
interface GqlComment {
  author: Author | null;
  body: string;
  /** A pending review has no submission time. */
  createdAt: string | null;
  url: string;
}

interface GqlPullRequest {
  /** Whether the base repository is private (an internal repository counts). */
  isPrivate: boolean;
  headRefOid: string;
  title: string;
  url: string;
  body: string;
  author: Author | null;
  comments: { totalCount: number; nodes: GqlComment[] };
  reviews: { totalCount: number; nodes: (GqlComment & { state: string })[] };
  reviewThreads: {
    totalCount: number;
    nodes: {
      isResolved: boolean;
      isOutdated: boolean;
      path: string;
      diffSide: 'LEFT' | 'RIGHT';
      line: number | null;
      startLine: number | null;
      originalLine: number | null;
      originalStartLine: number | null;
      comments: { nodes: (GqlComment & { originalCommit?: { oid: string } | null })[] };
    }[];
  };
  closingIssuesReferences: {
    nodes: { number: number; body: string; repository: { nameWithOwner: string } }[];
  } | null;
}

/** A captured name without trailing dots or `.git`. */
const repoName = (name: string) => name.replace(/\.+$/, '').replace(/\.git$/, '');

/**
 * Repositories a text names: `github.com/owner/name` links and `owner/name` references (also `owner/name#12`).
 * Lower-cased.
 */

export function referencedRepos(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)/g))
    found.add(`${match[1]}/${repoName(match[2])}`.toLowerCase());
  for (const match of text.matchAll(
    /(?<![\w./-])([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]*[A-Za-z0-9_-])(?=#\d|[\s,;:)\]'"`]|\.(?:\s|$)|$)/gm
  ))
    found.add(`${match[1]}/${repoName(match[2])}`.toLowerCase());
  return [...found];
}

export function createResearchGitHub(deps: { client: () => Octokit; spec: ResearchRunSpec }) {
  const { spec } = deps;
  const own = split(spec.repo);
  /** A GitHub failure the researcher reads, without request details. */
  const guarded = async <T>(what: string, task: () => Promise<T>): Promise<T> => {
    try {
      return await task();
    } catch (error) {
      if (error instanceof ResearchToolError) throw error;
      const code = status(error);
      return fail(
        code === 404 || code === 403
          ? `${what}: not found, or this account cannot read it.`
          : `${what}: GitHub did not answer (${typeof code === 'number' ? code : 'error'}).`
      );
    }
  };
  const comment = (repo: string, value: GqlComment): DiscussionComment => ({
    repo,
    url: value.url,
    author: value.author?.login ?? 'ghost',
    createdAt: value.createdAt ?? '',
    body: clip(value.body),
  });

  /** The PR's discussion, read once per run: gh_pr_discussion and the repository allow list both use it. */
  let discussion: Promise<GqlPullRequest> | undefined;
  const readDiscussion = () => {
    discussion ??= (async () => {
      const data = await deps.client().graphql<{
        repository: { isPrivate: boolean; pullRequest: Omit<GqlPullRequest, 'isPrivate'> | null } | null;
      }>(
        `query($owner: String!, $name: String!, $number: Int!, $limit: Int!) {
          repository(owner: $owner, name: $name) {
            isPrivate
            pullRequest(number: $number) {
              headRefOid title url body author { login }
              comments(first: $limit) { totalCount nodes { author { login } body createdAt url } }
              reviews(first: $limit) { totalCount nodes { author { login } body createdAt: submittedAt url state } }
              reviewThreads(first: $limit) {
                totalCount
                nodes {
                  isResolved isOutdated path diffSide line startLine originalLine originalStartLine
                  comments(first: 10) { nodes { author { login } body createdAt url originalCommit { oid } } }
                }
              }
              closingIssuesReferences(first: 10) { nodes { number body repository { nameWithOwner } } }
            }
          }
        }`,
        { owner: own.owner, name: own.repo, number: spec.number, limit: GITHUB_ITEM_LIMIT }
      );
      const pr = data.repository?.pullRequest;
      if (!data.repository || !pr) return fail(`PR #${spec.number} was not found.`);
      return { ...pr, isPrivate: data.repository.isPrivate };
    })();
    // A failed read is tried again on the next call.
    discussion.catch(() => (discussion = undefined));
    return discussion;
  };

  /**
   * Where a review thread points, at one of the PR's commits, or undefined. A LEFT-side thread's line is in the base;
   * a RIGHT-side one's is in the head GitHub knows, used only when that is this run's head. Otherwise the line the
   * thread was written on, when its commit is the base or the head.
   */
  function threadLocation(
    thread: GqlPullRequest['reviewThreads']['nodes'][number],
    currentHead: string,
    originalCommit: string | undefined
  ): ResearchLocation | undefined {
    const at = (rev: string, start: number | null, end: number) => ({
      repo: spec.repo,
      path: thread.path,
      rev,
      startLine: start ?? end,
      endLine: end,
    });
    if (thread.line && thread.diffSide === 'LEFT') return at(spec.baseSha, thread.startLine, thread.line);
    if (thread.line && thread.diffSide === 'RIGHT' && currentHead === spec.headSha)
      return at(spec.headSha, thread.startLine, thread.line);
    if (thread.originalLine && (originalCommit === spec.baseSha || originalCommit === spec.headSha))
      return at(originalCommit, thread.originalStartLine, thread.originalLine);
    return undefined;
  }

  async function ghPrDiscussion(): Promise<GhPrDiscussionResult> {
    return guarded(`PR #${spec.number}`, async () => {
      const pr = await readDiscussion();
      const threads: ReviewThread[] = pr.reviewThreads.nodes.map((thread) => {
        const first = thread.comments.nodes[0] as (typeof thread.comments.nodes)[number] | undefined;
        const location = threadLocation(thread, pr.headRefOid, first?.originalCommit?.oid);
        return {
          repo: spec.repo,
          url: first?.url ?? pr.url,
          resolved: thread.isResolved,
          outdated: thread.isOutdated,
          ...(location ? { location } : {}),
          comments: thread.comments.nodes.map((value) => comment(spec.repo, value)),
        };
      });
      // Submitted reviews with a summary: a pending review is a draft no one else can see.
      const reviews = pr.reviews.nodes.filter(
        (review) => review.state !== 'PENDING' && review.createdAt && review.body.trim()
      );
      return {
        repo: spec.repo,
        url: pr.url,
        title: pr.title,
        author: pr.author?.login ?? 'ghost',
        body: clip(pr.body),
        comments: [...pr.comments.nodes, ...reviews]
          .map((value) => comment(spec.repo, value))
          // Null-safe: `comment` gives a missing time ''.
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        reviewThreads: threads,
        linkedIssues: (pr.closingIssuesReferences?.nodes ?? []).map((issue) => issue.number),
        truncated:
          pr.comments.totalCount > GITHUB_ITEM_LIMIT ||
          pr.reviews.totalCount > GITHUB_ITEM_LIMIT ||
          pr.reviewThreads.totalCount > GITHUB_ITEM_LIMIT,
      };
    });
  }

  /**
   * Which repositories gh_issue and gh_file may read, so text in a PR cannot steer the researcher into any private
   * repository the account can see. Always the PR's base and head repositories. When the base repository is private,
   * also others with its owner and repositories the PR's body, comments, reviews or linked issues name: only people
   * with access to it can write those. On a public repository, nothing else.
   */
  async function assertReadable(repo: string) {
    const name = repo.toLowerCase();
    const base = spec.repo.toLowerCase();
    if (name === base || name === spec.headRepo?.toLowerCase()) return;
    const pr = await readDiscussion();
    // On a public repository anyone can write the PR's text, so it widens nothing.
    if (!pr.isPrivate) fail(`Research on a public repository reads only the PR's own repositories, not ${repo}.`);
    // On a private one, everyone who can write there can already read it.
    if (name.split('/')[0] === base.split('/')[0]) return;
    const issues = pr.closingIssuesReferences?.nodes ?? [];
    const texts = [
      pr.body,
      ...pr.comments.nodes.map((value) => value.body),
      ...pr.reviews.nodes.filter((review) => review.state !== 'PENDING').map((review) => review.body),
      ...pr.reviewThreads.nodes.flatMap((thread) => thread.comments.nodes.map((value) => value.body)),
      ...issues.map((issue) => issue.body),
    ];
    const named = new Set([
      ...issues.map((issue) => issue.repository.nameWithOwner.toLowerCase()),
      ...texts.flatMap((text) => referencedRepos(text)),
    ]);
    if (!named.has(name))
      fail(
        `${repo} is not this PR's repository, a repository of its owner, or one the PR's discussion links. Research reads only those.`
      );
  }

  const repoOf = (value: unknown) => {
    if (value === undefined || value === null || value === '') return spec.repo;
    if (typeof value !== 'string' || !REPO.test(value)) return fail('`repo` must be `owner/name`.');
    return value;
  };

  async function ghIssue(raw: unknown): Promise<GhIssueResult> {
    const input = inputObject(raw);
    const repo = repoOf(input.repo);
    const number = input.number;
    if (typeof number !== 'number' || !Number.isInteger(number) || number < 1)
      return fail('`number` must be an issue number.');
    return guarded(`Issue ${repo}#${number}`, async () => {
      await assertReadable(repo);
      const client = deps.client();
      const issue = (await client.rest.issues.get({ ...split(repo), issue_number: number })).data;
      const comments = (
        await client.rest.issues.listComments({ ...split(repo), issue_number: number, per_page: GITHUB_ITEM_LIMIT })
      ).data;
      return {
        repo,
        url: issue.html_url,
        number,
        title: issue.title,
        state: issue.state,
        author: issue.user?.login ?? 'ghost',
        body: clip(issue.body),
        comments: comments.map((value) => ({
          repo,
          url: value.html_url,
          author: value.user?.login ?? 'ghost',
          createdAt: value.created_at,
          body: clip(value.body),
        })),
        truncated: issue.comments > comments.length,
      };
    });
  }

  const historyCommit = (
    repo: string,
    value: {
      oid: string;
      url: string;
      message: string;
      date: string;
      author: string;
    }
  ): HistoryCommit => ({
    repo,
    url: value.url,
    sha: value.oid,
    author: value.author,
    date: value.date,
    message: clip(value.message, 1000),
  });

  async function ghHistory(raw: unknown): Promise<GhHistoryResult> {
    const input = inputObject(raw);
    const rev = pinnedRev(spec, input.rev);
    const file = repoPath(input.path);
    return guarded(`History of ${file}`, async () => {
      const commits = (
        await deps.client().rest.repos.listCommits({
          ...own,
          sha: rev,
          ...(file ? { path: file } : {}),
          per_page: GITHUB_ITEM_LIMIT,
        })
      ).data;
      return {
        repo: spec.repo,
        path: file,
        rev,
        startLine: 0,
        endLine: 0,
        commits: commits.map((value) =>
          historyCommit(spec.repo, {
            oid: value.sha,
            url: value.html_url,
            message: value.commit.message,
            date: value.commit.author?.date ?? value.commit.committer?.date ?? '',
            author: value.author?.login ?? value.commit.author?.name ?? 'unknown',
          })
        ),
        truncated: commits.length >= GITHUB_ITEM_LIMIT,
      };
    });
  }

  async function ghBlame(raw: unknown): Promise<GhBlameResult> {
    const input = inputObject(raw);
    const rev = pinnedRev(spec, input.rev);
    const file = repoPath(input.path);
    if (!file) fail('`path` must name a file.');
    const start = typeof input.startLine === 'number' ? input.startLine : 1;
    const end = typeof input.endLine === 'number' ? input.endLine : Number.MAX_SAFE_INTEGER;
    return guarded(`Blame of ${file}`, async () => {
      const data = await deps.client().graphql<{
        repository: {
          object: {
            blame?: {
              ranges: {
                startingLine: number;
                endingLine: number;
                commit: {
                  oid: string;
                  url: string;
                  message: string;
                  committedDate: string;
                  author: { name: string | null; user: Author | null } | null;
                };
              }[];
            };
          } | null;
        } | null;
      }>(
        `query($owner: String!, $name: String!, $oid: GitObjectID!, $path: String!) {
          repository(owner: $owner, name: $name) {
            object(oid: $oid) {
              ... on Commit {
                blame(path: $path) {
                  ranges {
                    startingLine endingLine
                    commit { oid url message: messageHeadline committedDate author { name user { login } } }
                  }
                }
              }
            }
          }
        }`,
        { owner: own.owner, name: own.repo, oid: rev, path: file }
      );
      const ranges = (data.repository?.object?.blame?.ranges ?? []).filter(
        (range) => range.endingLine >= start && range.startingLine <= end
      );
      const kept: BlameRange[] = ranges.slice(0, GITHUB_ITEM_LIMIT).map((range) => ({
        repo: spec.repo,
        path: file,
        rev,
        startLine: Math.max(range.startingLine, start),
        endLine: Math.min(range.endingLine, end),
        commit: historyCommit(spec.repo, {
          oid: range.commit.oid,
          url: range.commit.url,
          message: range.commit.message,
          date: range.commit.committedDate,
          author: range.commit.author?.user?.login ?? range.commit.author?.name ?? 'unknown',
        }),
      }));
      return { ranges: kept, truncated: ranges.length > kept.length };
    });
  }

  async function ghRelatedPrs(raw: unknown): Promise<GhRelatedPrsResult> {
    const input = inputObject(raw);
    const file = repoPath(input.path);
    if (!file) fail('`path` must name a file or folder.');
    return guarded(`PRs that changed ${file}`, async () => {
      const data = await deps.client().graphql<{
        repository: {
          object: {
            history?: {
              nodes: {
                associatedPullRequests: {
                  nodes: {
                    number: number;
                    title: string;
                    state: string;
                    mergedAt: string | null;
                    url: string;
                    author: Author | null;
                  }[];
                };
              }[];
            };
          } | null;
        } | null;
      }>(
        `query($owner: String!, $name: String!, $oid: GitObjectID!, $path: String!, $limit: Int!) {
          repository(owner: $owner, name: $name) {
            object(oid: $oid) {
              ... on Commit {
                history(first: $limit, path: $path) {
                  nodes { associatedPullRequests(first: 3) { nodes { number title state mergedAt url author { login } } } }
                }
              }
            }
          }
        }`,
        { owner: own.owner, name: own.repo, oid: spec.baseSha, path: file, limit: GITHUB_ITEM_LIMIT }
      );
      const prs = new Map<number, RelatedPr>();
      for (const commit of data.repository?.object?.history?.nodes ?? [])
        for (const pr of commit.associatedPullRequests.nodes)
          if (pr.number !== spec.number && !prs.has(pr.number))
            prs.set(pr.number, {
              repo: spec.repo,
              url: pr.url,
              number: pr.number,
              title: pr.title,
              state: pr.state,
              mergedAt: pr.mergedAt,
              author: pr.author?.login ?? 'ghost',
            });
      const list = [...prs.values()];
      return { path: file, prs: list.slice(0, GITHUB_ITEM_LIMIT), truncated: list.length > GITHUB_ITEM_LIMIT };
    });
  }

  async function ghFile(raw: unknown): Promise<GhFileResult> {
    const input = inputObject(raw);
    if (typeof input.repo !== 'string' || !REPO.test(input.repo)) return fail('`repo` must be `owner/name`.');
    const repo = input.repo;
    const file = repoPath(input.path);
    if (!file) fail('`path` must name a file.');
    if (typeof input.ref !== 'string' || !input.ref.trim() || input.ref.length > 250)
      return fail('`ref` must name a commit.');
    // The PR's own repository is pinned to its two commits, as `read` is.
    const ownRepo = repo.toLowerCase() === spec.repo.toLowerCase();
    const pinned = ownRepo ? pinnedRev(spec, input.ref) : undefined;
    return guarded(`${repo}:${file}`, async () => {
      await assertReadable(repo);
      const client = deps.client();
      const sha = pinned ?? (await client.rest.repos.getCommit({ ...split(repo), ref: input.ref as string })).data.sha;
      const content = (await client.rest.repos.getContent({ ...split(repo), path: file, ref: sha })).data;
      if (Array.isArray(content) || content.type !== 'file') return fail(`${file} is not a file in ${repo}.`);
      if (content.size > FILE_BYTE_LIMIT || !('content' in content) || !content.content)
        return fail(`${file} is larger than ${FILE_BYTE_LIMIT} bytes.`);
      const data = Buffer.from(content.content, 'base64');
      if (data.includes(0)) return fail(`${file} is a binary file.`);
      return {
        repo,
        path: file,
        rev: sha,
        ...numberedLines(data.toString('utf8'), input.startLine, input.endLine, file),
      };
    });
  }

  const tools = {
    gh_pr_discussion: () => ghPrDiscussion(),
    gh_issue: ghIssue,
    gh_history: ghHistory,
    gh_blame: ghBlame,
    gh_related_prs: ghRelatedPrs,
    gh_file: ghFile,
  } satisfies Record<ResearchGitHubToolName, (input: unknown) => Promise<unknown>>;
  return tools;
}
