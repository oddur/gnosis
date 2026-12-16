import type { Octokit } from '@octokit/rest';
import { githubRateLimit } from '../lib/github-client';
import { parsePrUrl } from '../lib/github';
import {
  PR_ARTIFACTS_API_VERSION,
  newestArtifactFirst,
  parsePrArtifacts,
  type PrArtifact,
  type PrArtifactsResult,
  type PrArtifactsTarget,
} from '../lib/pr-artifacts';

/** GitHub serves at most 100 a page. Three pages is far more artifacts than a PR shows in practice. */
const PAGE_SIZE = 100;
const MAX_PAGES = 3;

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
 * Reads every artifact on a PR, the newest version of each whatever its commit (`commit_oid=all`). The list already
 * carries each artifact's body, type, commit and authors, so no per-artifact read is needed; the detail endpoint adds
 * only the version history. GET responses go through the client's HTTP cache (60 seconds, then ETag revalidation);
 * `force` skips it, as after a push.
 *
 * A 404 means the preview is off for this user, or the API is gone: the result is `unavailable`, logged once. A 403
 * that is not a rate limit is `forbidden`, for the scope prompt. Anything else throws.
 */
export async function readPrArtifacts(
  client: Pick<Octokit, 'request'>,
  input: PrArtifactsTarget,
  options: { force?: boolean } = {},
  log: (message: string) => void = (message) => console.warn(message)
): Promise<PrArtifactsResult> {
  const { owner, repo, pullNumber } = parsePrUrl(input.url);
  const artifacts: PrArtifact[] = [];
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const response = await client.request('GET /repos/{owner}/{repo}/pulls/{pull_number}/artifacts', {
        owner,
        repo,
        pull_number: pullNumber,
        commit_oid: 'all',
        per_page: PAGE_SIZE,
        page,
        headers: {
          'x-github-api-version': PR_ARTIFACTS_API_VERSION,
          ...(options.force ? { 'cache-control': 'no-cache' } : {}),
        },
      });
      const data: unknown = response.data;
      artifacts.push(...parsePrArtifacts(data));
      const header: unknown = (response.headers as Record<string, unknown>).link;
      const link = typeof header === 'string' ? header : '';
      if (!Array.isArray(data) || data.length < PAGE_SIZE || !/\brel="next"/.test(link)) break;
    }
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
  const seen = new Set<number>();
  return {
    state: 'ok',
    url: input.url,
    headSha: input.headSha.toLowerCase(),
    artifacts: artifacts.filter((a) => !seen.has(a.number) && seen.add(a.number)).sort(newestArtifactFirst),
    checkedAt: Date.now(),
  };
}
