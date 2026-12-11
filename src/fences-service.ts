import type { Octokit } from '@octokit/rest';
import { githubCacheFor } from '../lib/github-client';
import { EMPTY_FENCES, fencesKey, keepFencesResult, readFenceCards, type CommitInfo, type FencesRequest, type FencesResult, type GuardCandidate } from '../lib/fences';
import { detectFences, type FenceSources } from '../lib/fences-pipeline';
import { gitHubFenceHistory, type FenceStore } from '../lib/fences-github';
import type { LocalClones } from '../lib/local-clone';

/**
 * Fences in the main process (lib/fences.ts): the renderer asks after a PR's diff loads, in the background, and gets the
 * cards for its removed guards. History comes from a linked local clone when there is one (`git blame -w -M -C`, which
 * follows moves itself), else from GitHub (lib/fences-github.ts). The research clone is not used: it holds only the PR's
 * two commits with no history, so blame there would name the base commit for every line.
 *
 * One result is kept per PR, comparison base and head: in memory, and in the account's GitHub cache so a later open
 * reads nothing. A capped result is kept (the same request gives the same result); a partial one (the time limit, a
 * failed read) is returned but never kept.
 */
export interface FencesServiceDeps {
  /** The guards among a base text's removed lines, parsed in the tree-sitter worker. */
  guards: (path: string, text: string, removed: number[], readded: string[]) => Promise<GuardCandidate[] | undefined>;
  /** A file's text at the request's base (src/schema-sources.ts: a linked clone, else GitHub). */
  readBase: (request: FencesRequest, client: Octokit) => (path: string) => Promise<string | null | undefined>;
  local?: Pick<LocalClones, 'read'>;
  now?: () => number;
}

const KEPT_RESULTS = 32;
const resultKey = (request: FencesRequest) => `fences-result:v1:${fencesKey(request)}`;
const isResult = (value: unknown): value is FencesResult =>
  !!value && typeof value === 'object' && typeof (value as FencesResult).candidates === 'number' && Array.isArray((value as FencesResult).cards);

/** The repository a PR URL names, `owner/name`. */
const urlRepo = (url: string) => /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)?.[1];

export function createFencesService(deps: FencesServiceDeps) {
  const results = new Map<string, Promise<FencesResult>>();
  const keep = (key: string, value: Promise<FencesResult>) => {
    results.set(key, value);
    while (results.size > KEPT_RESULTS) results.delete(results.keys().next().value as string);
  };

  function sources(request: FencesRequest, client: Octokit, repo: string): FenceSources {
    const cache = githubCacheFor(client);
    const store: FenceStore | undefined = cache && {
      get: (key) => cache.get(key, (value): value is unknown => value !== undefined)?.value,
      set: (key, value) => cache.set(key, value),
    };
    const github = gitHubFenceHistory(client, repo, store);
    const local = deps.local;
    return {
      readBase: deps.readBase(request, client),
      guards: deps.guards,
      blame: async (commit, path, line) =>
        (local && (await local.read(repo, (clone) => clone.blameLine(commit, path, line)).catch(() => undefined))) ?? github.blame(commit, path, line),
      commit: async (sha) => {
        const fromClone = local
          ? await local
              .read(repo, async (clone): Promise<CommitInfo> => {
                const parents = await clone.parents(sha);
                // A merge or a root commit: no single parent to compare with, so its trail is unclear.
                if (parents.length !== 1) return { sha, parents, files: [] };
                const files = await clone.between(parents[0], sha);
                return {
                  sha,
                  parents,
                  files: files.map((file) => ({
                    path: file.filename,
                    ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
                    status: file.status,
                    ...(file.patch !== undefined ? { patch: file.patch } : {}),
                  })),
                };
              })
              .catch(() => undefined)
          : undefined;
        return fromClone ?? github.commit(sha);
      },
      pulls: (sha) => github.pulls(sha),
    };
  }

  /** The cards for a PR's removed guards; an empty result for anything Fences does not read (a local review). */
  function read(request: FencesRequest, client: Octokit): Promise<FencesResult> {
    const repo = request.baseRepo ?? urlRepo(request.url);
    if (!repo || !urlRepo(request.url)) return Promise.resolve(EMPTY_FENCES);
    const key = fencesKey(request);
    const kept = results.get(key);
    if (kept) return kept;
    const cache = githubCacheFor(client);
    const saved = cache?.get(resultKey(request), isResult)?.value;
    if (saved) {
      const value = Promise.resolve({ ...saved, cards: readFenceCards(saved.cards) });
      keep(key, value);
      return value;
    }
    const work = detectFences(request, sources(request, client, repo), { repo, now: deps.now }).then((result) => {
      if (!keepFencesResult(result)) results.delete(key);
      else cache?.set(resultKey(request), result);
      return result;
    });
    work.catch(() => results.delete(key));
    keep(key, work);
    return work;
  }

  return { read };
}

export type FencesService = ReturnType<typeof createFencesService>;
