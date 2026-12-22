import type { Octokit } from '@octokit/rest';
import { githubRateLimit } from '../lib/github-client';
import { parsePrUrl } from '../lib/github';
import {
  PR_ARTIFACTS_API_VERSION,
  PR_ARTIFACTS_LIMIT,
  parsePrArtifacts,
  type PrArtifactsResult,
  type PrArtifactsTarget,
} from '../lib/pr-artifacts';

/**
 * Page sizes, largest first. GitHub answers 503 "Artifact storage is temporarily unavailable" when a page carries
 * large bodies (docs/research/pr-artifacts-spike.md), so a failed page is read again in smaller pages, down to one
 * artifact a page. What loads is kept; what still fails is counted.
 */
const PAGE_SIZES = [100, 10, 1] as const;
/** A bound on the smaller-page retries, so a storage outage costs at most this many requests per read. */
const MAX_REQUESTS = 40;

let loggedUnavailable = false;
/** Tests reset the one-time log. */
export function resetArtifactsLog() {
  loggedUnavailable = false;
}

export function validArtifactsTarget(input: unknown): PrArtifactsTarget {
  const value = input as Partial<PrArtifactsTarget> | null;
  if (
    !value ||
    typeof value.url !== 'string' ||
    !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(value.url) ||
    typeof value.headSha !== 'string' ||
    !/^[a-f\d]{40}$/i.test(value.headSha)
  )
    throw Error('The PR revision is missing. Refresh the PR.');
  return { url: value.url, headSha: value.headSha };
}

/**
 * Reads every artifact on a PR, the newest version of each whatever its commit (`commit_oid=all`), up to
 * `PR_ARTIFACTS_LIMIT`. The list already carries each artifact's body, type, commit and authors, so no per-artifact
 * read is needed; the detail endpoint adds only the version history. GET responses go through the client's HTTP cache
 * (60 seconds, then ETag revalidation); `force` skips it.
 *
 * A 404 means the preview is off for this user, or the API is gone: the result is `unavailable`, logged once. A 403
 * that is not a rate limit is `forbidden`, for the scope prompt. A 503 retries with smaller pages (`PAGE_SIZES`).
 * Anything else throws.
 */
export async function readPrArtifacts(
  client: Pick<Octokit, 'request'>,
  input: PrArtifactsTarget,
  options: { force?: boolean } = {},
  log: (message: string) => void = (message) => console.warn(message)
): Promise<PrArtifactsResult> {
  const { owner, repo, pullNumber } = parsePrUrl(input.url);
  let requests = 0;
  const readPage = async (size: number, page: number) => {
    requests++;
    const response = await client.request('GET /repos/{owner}/{repo}/pulls/{pull_number}/artifacts', {
      owner,
      repo,
      pull_number: pullNumber,
      commit_oid: 'all',
      per_page: size,
      page,
      headers: {
        'x-github-api-version': PR_ARTIFACTS_API_VERSION,
        ...(options.force ? { 'cache-control': 'no-cache' } : {}),
      },
    });
    const data: unknown = response.data;
    const header: unknown = (response.headers as Record<string, unknown>).link;
    const items: unknown[] = Array.isArray(data) ? data : [];
    return { items, more: items.length === size && typeof header === 'string' && /\brel="next"/.test(header) };
  };
  /** Reads `span` artifacts from `offset`, a multiple of the page size at `level`. `end`: GitHub has no more. */
  const readRange = async (
    offset: number,
    span: number,
    level: number
  ): Promise<{ items: unknown[]; failed: number; end: boolean }> => {
    const size = PAGE_SIZES[level];
    const items: unknown[] = [];
    let failed = 0;
    for (let at = offset; at < offset + span; at += size) {
      // Out of retries: what loaded shows, with a note that some could not.
      if (requests >= MAX_REQUESTS) return { items, failed: failed + 1, end: true };
      try {
        const page = await readPage(size, at / size + 1);
        items.push(...page.items);
        if (!page.more) return { items, failed, end: true };
      } catch (error) {
        if ((error as { status?: unknown }).status !== 503) throw error;
        if (level === PAGE_SIZES.length - 1) {
          failed++;
          continue;
        }
        const smaller = await readRange(at, size, level + 1);
        items.push(...smaller.items);
        failed += smaller.failed;
        if (smaller.end) return { items, failed, end: true };
      }
    }
    return { items, failed, end: false };
  };
  let read: Awaited<ReturnType<typeof readRange>>;
  try {
    read = await readRange(0, PR_ARTIFACTS_LIMIT, 0);
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (status === 404) {
      if (!loggedUnavailable) {
        loggedUnavailable = true;
        log('[artifacts] GitHub answered 404 for PR artifacts. The preview may be off for this account; hiding them.');
      }
      return { state: 'unavailable', url: input.url };
    }
    if (status === 403 && !githubRateLimit(error))
      return {
        state: 'forbidden',
        url: input.url,
        message: 'GitHub did not let Gnosis read this PR’s artifacts.',
      };
    throw error;
  }
  const capped = !read.end;
  if (capped) log(`[artifacts] ${input.url} has more than ${PR_ARTIFACTS_LIMIT} artifacts; showing the first ${PR_ARTIFACTS_LIMIT}.`);
  if (read.failed) log(`[artifacts] GitHub could not serve ${read.failed} artifact page(s) of ${input.url} (503).`);
  const seen = new Set<number>();
  return {
    state: 'ok',
    url: input.url,
    headSha: input.headSha.toLowerCase(),
    artifacts: parsePrArtifacts(read.items).filter((a) => !seen.has(a.number) && seen.add(a.number)),
    checkedAt: Date.now(),
    ...(read.failed ? { failed: read.failed } : {}),
    ...(capped ? { capped } : {}),
  };
}
