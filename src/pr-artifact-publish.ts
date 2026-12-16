import type { Octokit } from '@octokit/rest';
import { githubRateLimit } from '../lib/github-client';
import { parsePrUrl } from '../lib/github';
import {
  ARTIFACT_API_VERSION,
  ARTIFACT_NAME,
  ATTACH_MESSAGES,
  artifactGuard,
  artifactUrl,
  type ArtifactExplained,
  type AttachFailure,
  type AttachedArtifact,
} from '../lib/pr-artifact-attach';

/**
 * Writes the "Gnosis explanation" artifact on a PR (docs/research/pr-artifacts-spike.md), for Attach to PR:
 *
 * 1. Reads the PR again, without the cache, and applies the guard (lib/pr-artifact-attach.ts `artifactGuard`).
 * 2. PUTs the body by name, pinned to the explained commit: 201 created it, 200 added a version.
 * 3. A 503 may still have stored the write, so it reads the artifact back before it writes again, once. A write read
 *    back counts as created when this device knew of no artifact on the PR (`known`), or the artifact has one version.
 *
 * Every failure is a result, not a throw, so the dialog can say what to do and keep the link.
 */
export async function publishExplanationArtifact(
  client: Pick<Octokit, 'request'>,
  input: { prUrl: string; body: string; explained: ArtifactExplained; allowOlder?: boolean; known?: boolean },
  now: () => number = Date.now,
  /** Each GitHub call's limit: a stalled request ends, so the dialog never waits for ever. */
  timeoutMs = ARTIFACT_TIMEOUT_MS
): Promise<({ ok: true; created: boolean } & AttachedArtifact) | AttachFailure> {
  const { owner, repo, pullNumber } = parsePrUrl(input.prUrl);
  const headers = { 'x-github-api-version': ARTIFACT_API_VERSION };
  const commit = input.explained.headSha.toLowerCase();
  const done = (number: number, created: boolean) => ({
    ok: true as const,
    created,
    number,
    url: artifactUrl(`${owner}/${repo}`, pullNumber, number),
    headSha: commit,
    attachedAt: now(),
  });

  let pr: { state: string; merged?: boolean | null; head: { sha: string } };
  try {
    pr = (
      await client.request('GET /repos/{owner}/{repo}/pulls/{pull_number}', {
        owner,
        repo,
        pull_number: pullNumber,
        headers: { 'cache-control': 'no-cache' },
        request: { signal: AbortSignal.timeout(timeoutMs) },
      })
    ).data;
  } catch (error) {
    // A 404 here is the PR, not the artifacts preview.
    if ((error as { status?: unknown }).status === 404) return { ok: false, code: 'pr-missing', message: ATTACH_MESSAGES.prMissing };
    return failure(error);
  }
  const guard = artifactGuard(
    { state: pr.state, merged: pr.merged === true, headSha: pr.head.sha },
    input.explained,
    { allowOlder: input.allowOlder }
  );
  if (!guard.ok) return { ok: false, code: guard.code, message: guard.message, ...(guard.code === 'moved' ? { head: guard.head } : {}) };

  const put = () =>
    client.request('PUT /repos/{owner}/{repo}/pulls/{pull_number}/artifacts/{name}', {
      owner,
      repo,
      pull_number: pullNumber,
      name: ARTIFACT_NAME,
      type: 'generic',
      body: input.body,
      commit_oid: commit,
      headers,
      request: { signal: AbortSignal.timeout(timeoutMs) },
    });
  /** The write as GitHub stored it, if it did: this name, this body and this commit. */
  const readBack = async (): Promise<number | undefined> => {
    for (let page = 1; page <= 5; page++) {
      const response = await client.request('GET /repos/{owner}/{repo}/pulls/{pull_number}/artifacts', {
        owner,
        repo,
        pull_number: pullNumber,
        commit_oid: commit,
        per_page: 100,
        page,
        headers: { ...headers, 'cache-control': 'no-cache' },
        request: { signal: AbortSignal.timeout(timeoutMs) },
      });
      const items = Array.isArray(response.data) ? (response.data as unknown[]) : [];
      const found = items.find((item): item is { number: number } => {
        const value = item as { name?: unknown; body?: unknown; number?: unknown; commit_oid?: unknown };
        return value.name === ARTIFACT_NAME && value.body === input.body && typeof value.number === 'number' && String(value.commit_oid).toLowerCase() === commit;
      });
      if (found) return found.number;
      if (items.length < 100) return undefined;
    }
    return undefined;
  };

  /** Whether the artifact has exactly one version: the read-back write created it. False when that can't be read. */
  const oneVersion = async (number: number): Promise<boolean> => {
    try {
      const response = await client.request('GET /repos/{owner}/{repo}/pulls/{pull_number}/artifacts/{artifact_number}', {
        owner,
        repo,
        pull_number: pullNumber,
        artifact_number: number,
        per_page: 2,
        headers: { ...headers, 'cache-control': 'no-cache' },
        request: { signal: AbortSignal.timeout(timeoutMs) },
      });
      const data = response.data as { versions?: unknown; has_next_page?: unknown };
      return Array.isArray(data.versions) && data.versions.length === 1 && data.has_next_page !== true;
    } catch {
      return false;
    }
  };

  let lastTimedOut = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await put();
      const number = (response.data as { number?: unknown }).number;
      if (typeof number !== 'number') return { ok: false, code: 'failed', message: 'GitHub didn’t say which artifact it wrote. Your link still works.' };
      return done(number, response.status === 201);
    } catch (error) {
      lastTimedOut = timedOut(error);
      // A 503 or a stall may still have stored the write: read it back before anything else.
      if ((error as { status?: unknown }).status !== 503 && !timedOut(error)) return failure(error);
      // Often stored anyway: never write twice when the first one is there.
      let stored: number | undefined;
      try {
        stored = await readBack();
      } catch {
        stored = undefined;
      }
      if (stored !== undefined) return done(stored, !input.known || (await oneVersion(stored)));
    }
  }
  return { ok: false, code: 'failed', message: lastTimedOut ? ATTACH_MESSAGES.timeout : ATTACH_MESSAGES.storage };
}

/** How long one artifact call may take. */
export const ARTIFACT_TIMEOUT_MS = 60_000;

/** A request that ran out of time: fetch's TimeoutError or AbortError, as is or wrapped by Octokit. */
function timedOut(error: unknown): boolean {
  const names = [(error as { name?: unknown }).name, ((error as { cause?: unknown }).cause as { name?: unknown } | undefined)?.name];
  return names.some((name) => name === 'TimeoutError' || name === 'AbortError');
}

/** A GitHub error as the dialog's result. */
function failure(error: unknown): AttachFailure {
  const status = (error as { status?: unknown }).status;
  if (status === 404) return { ok: false, code: 'unavailable', message: ATTACH_MESSAGES.unavailable };
  if ((status === 403 || status === 401) && !githubRateLimit(error)) return { ok: false, code: 'forbidden', message: ATTACH_MESSAGES.forbidden };
  if (status === 409) return { ok: false, code: 'conflict', message: ATTACH_MESSAGES.conflict };
  if (status === 422) {
    const detail = (error as { response?: { data?: { message?: unknown } } }).response?.data?.message;
    return { ok: false, code: 'failed', message: typeof detail === 'string' && detail ? `GitHub refused the artifact: ${detail}. Your link still works.` : ATTACH_MESSAGES.invalid };
  }
  if (timedOut(error)) return { ok: false, code: 'failed', message: ATTACH_MESSAGES.timeout };
  const text = error instanceof Error ? error.message : String(error);
  return { ok: false, code: 'failed', message: `Gnosis couldn’t attach the explanation: ${text}. Your link still works.` };
}

/** Deletes a PR artifact by its number (Settings › Shared links, deleting the link it points to). A 404 is gone already. */
export async function deleteExplanationArtifact(client: Pick<Octokit, 'request'>, artifact: { repo: string; pr: number; number: number }): Promise<void> {
  const [owner, repo] = artifact.repo.split('/');
  try {
    await client.request('DELETE /repos/{owner}/{repo}/pulls/{pull_number}/artifacts/{artifact_number}', {
      owner,
      repo,
      pull_number: artifact.pr,
      artifact_number: artifact.number,
      headers: { 'x-github-api-version': ARTIFACT_API_VERSION },
    });
  } catch (error) {
    if ((error as { status?: unknown }).status !== 404) throw error;
  }
}
