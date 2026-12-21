import type { Octokit } from '@octokit/rest';
import { parsePrUrl, wholeDiffFiles } from '../lib/github';
import { githubCacheFor } from '../lib/github-client';
import { localClones } from '../lib/local-clone';
import { baselineIsAncestor, isCommitSha, type Interdiff, type InterdiffFile } from '../lib/since-review';

/**
 * Reads the comparison from the reader's review baseline to the PR's head ("Changes since your review",
 * lib/since-review.ts), from the local clone when there is one, else from GitHub's compare. Both ends are commits, so
 * an answer is cached for good. A baseline that is not an ancestor of the head, or that no longer exists, is
 * `rewritten`: the caller falls back to section-level badges.
 */

interface ApiFile {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/;
export interface InterdiffRequest {
  url: string;
  from: string;
  to: string;
}
export function parseInterdiffRequest(value: unknown): InterdiffRequest | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { url, from, to } = value as Record<string, unknown>;
  if (typeof url !== 'string' || !PR_URL.test(url) || !isCommitSha(from) || !isCommitSha(to)) return undefined;
  return { url, from, to };
}
const cacheKey = (request: InterdiffRequest) => `since-review:v1:${request.url}:${request.from}:${request.to}`;
const isInterdiff = (value: unknown): value is Interdiff =>
  !!value &&
  typeof value === 'object' &&
  ((value as Interdiff).kind === 'rewritten' || ((value as Interdiff).kind === 'files' && Array.isArray((value as { files?: unknown }).files)));

function fileValue(file: ApiFile): InterdiffFile {
  return {
    path: file.filename,
    ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
    status: file.status === 'added' ? 'added' : file.status === 'removed' ? 'deleted' : file.status === 'renamed' ? 'renamed' : 'modified',
    additions: file.additions,
    deletions: file.deletions,
    ...(file.patch !== undefined ? { patch: file.patch } : {}),
  };
}
/** A missing commit (force-pushed away and pruned) answers 404 or 422: the baseline is gone. */
const missingCommit = (error: unknown) => {
  const status = (error as { status?: unknown }).status;
  return status === 404 || status === 422;
};

export function createSinceReviewService(clones = localClones) {
  const memory = new Map<string, Interdiff>();
  const pending = new Map<string, Promise<Interdiff>>();
  async function read(client: Octokit, request: InterdiffRequest): Promise<Interdiff> {
    const key = cacheKey(request);
    const known = memory.get(key) ?? githubCacheFor(client)?.get(key, isInterdiff)?.value;
    if (known) return known;
    const running = pending.get(key);
    if (running) return running;
    const job = (async (): Promise<Interdiff> => {
      const { owner, repo } = parsePrUrl(request.url);
      const base = { url: request.url, from: request.from, to: request.to };
      const local = await clones.read(`${owner}/${repo}`, async (clone) => {
        if ((await clone.mergeBase(request.from, request.to)) !== request.from) return 'rewritten' as const;
        return clone.between(request.from, request.to);
      });
      let value: Interdiff;
      if (local === 'rewritten') value = { kind: 'rewritten', ...base };
      else if (local) value = { kind: 'files', ...base, files: local.map(fileValue) };
      else {
        try {
          const { data } = await client.repos.compareCommits({ owner, repo, base: request.from, head: request.to, per_page: 1 });
          if (!baselineIsAncestor({ status: data.status, mergeBase: data.merge_base_commit.sha }, request.from))
            value = { kind: 'rewritten', ...base };
          else {
            let files = (data.files ?? []) as ApiFile[];
            // A comparison lists at most 300 files; the whole diff of the same commits has every one.
            if (files.length >= 300) {
              const whole = await wholeDiffFiles(client, owner, repo, request.from, request.to, files);
              if (whole) files = whole.files.map((file) => ({ ...file, status: file.status === 'deleted' ? 'removed' : file.status }));
            }
            value = { kind: 'files', ...base, files: files.map(fileValue) };
          }
        } catch (error) {
          if (!missingCommit(error)) throw error;
          value = { kind: 'rewritten', ...base };
        }
      }
      memory.set(key, value);
      while (memory.size > 100) memory.delete(memory.keys().next().value as string);
      githubCacheFor(client)?.set(key, value);
      return value;
    })().finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  }
  return { read };
}
