import type { Octokit } from '@octokit/rest';
import type { CommitInfo, CommitPull } from './fences';
import type { BlameHit, FenceSources } from './fences-pipeline';

/**
 * Fences' history reads from GitHub (lib/fences-pipeline.ts), for a repository without a linked clone and for the
 * measurement script: blame through GraphQL's `blame` field at a commit, a commit's parents and patches through the REST
 * commit API, and a commit's PRs through GraphQL's `associatedPullRequests` (the commit→PRs association, with the
 * issues each PR closes in the same request). Every request goes through the client given, so the app's scheduler,
 * rate-limit backoff and caches apply.
 *
 * Commits never change, so blame ranges and commits are kept in memory for the run's life, and each commit's PRs in
 * `store` (the app passes the account's GitHub cache).
 */

/** A small key-value store: the account's GitHub cache in the app, a Map in the script. */
export interface FenceStore {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}

interface BlameRange {
  startingLine: number;
  endingLine: number;
  commit: { oid: string };
}

const BLAME_QUERY = `query($owner: String!, $name: String!, $oid: GitObjectID!, $path: String!) {
  repository(owner: $owner, name: $name) {
    object(oid: $oid) { ... on Commit { blame(path: $path) { ranges { startingLine endingLine commit { oid } } } } }
  }
}`;

const PULLS_QUERY = `query($owner: String!, $name: String!, $oid: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    object(oid: $oid) {
      ... on Commit {
        associatedPullRequests(first: 5) {
          nodes {
            number title url headRefName merged mergedAt
            author { login }
            mergeCommit { oid }
            baseRepository { nameWithOwner }
            closingIssuesReferences(first: 5) { nodes { labels(first: 20) { nodes { name } } } }
          }
        }
      }
    }
  }
}`;

/** GitHub sends at most this many files of one commit. */
const COMMIT_FILE_LIMIT = 300;
const KEPT = 128;

function lru<V>(limit = KEPT) {
  const map = new Map<string, V>();
  return {
    get: (key: string) => {
      const value = map.get(key);
      if (value !== undefined) {
        map.delete(key);
        map.set(key, value);
      }
      return value;
    },
    set: (key: string, value: V) => {
      map.set(key, value);
      while (map.size > limit) map.delete(map.keys().next().value as string);
    },
    delete: (key: string) => map.delete(key),
  };
}

/** Kept PRs from before issue labels were read (`closingIssues`, a count) are read again. */
const isPulls = (value: unknown): value is CommitPull[] =>
  Array.isArray(value) &&
  value.every((pull) => !!pull && typeof pull === 'object' && typeof (pull as CommitPull).number === 'number' && Array.isArray((pull as CommitPull).closingIssueLabels));

export function gitHubFenceHistory(client: Octokit, repo: string, store?: FenceStore): Pick<FenceSources, 'blame' | 'commit' | 'pulls'> {
  const [owner, name] = repo.split('/');
  const blames = lru<Promise<BlameRange[] | undefined>>();
  const commits = lru<Promise<CommitInfo | undefined>>();
  /** A failed read is not kept: the next run asks again. */
  const remember = <V>(cache: ReturnType<typeof lru<Promise<V>>>, key: string, read: () => Promise<V>) => {
    const kept = cache.get(key);
    if (kept) return kept;
    const pending = read();
    cache.set(key, pending);
    pending.catch(() => cache.delete(key));
    return pending;
  };
  return {
    async blame(commit, path, line): Promise<BlameHit | undefined> {
      const ranges = await remember(blames, `${commit}\u0000${path}`, async () => {
        const data = await client.graphql<{ repository?: { object?: { blame?: { ranges?: BlameRange[] } } | null } | null }>(BLAME_QUERY, {
          owner,
          name,
          oid: commit,
          path,
        });
        return data.repository?.object?.blame?.ranges;
      });
      const range = ranges?.find((r) => line >= r.startingLine && line <= r.endingLine);
      return range ? { commit: range.commit.oid } : undefined;
    },
    commit(sha) {
      return remember(commits, sha, async () => {
        const { data } = await client.request('GET /repos/{owner}/{repo}/commits/{ref}', { owner, repo: name, ref: sha, per_page: COMMIT_FILE_LIMIT });
        const files = (data.files ?? []).map((file) => ({
          path: file.filename,
          ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
          status: file.status,
          ...(typeof file.patch === 'string' ? { patch: file.patch } : {}),
        }));
        return {
          sha: data.sha,
          parents: data.parents.map((parent) => parent.sha),
          files,
          ...(files.length >= COMMIT_FILE_LIMIT ? { truncated: true } : {}),
        };
      });
    },
    async pulls(sha) {
      const key = `fences-pulls:v2:${repo.toLowerCase()}:${sha}`;
      const kept = store?.get(key);
      if (isPulls(kept)) return kept;
      const data = await client.graphql<{
        repository?: {
          object?: {
            associatedPullRequests?: {
              nodes?: ({
                number: number;
                title: string;
                url: string;
                headRefName?: string;
                merged: boolean;
                mergedAt?: string | null;
                author?: { login?: string } | null;
                mergeCommit?: { oid?: string } | null;
                baseRepository?: { nameWithOwner?: string } | null;
                closingIssuesReferences?: { nodes?: ({ labels?: { nodes?: ({ name?: string } | null)[] } | null } | null)[] } | null;
              } | null)[];
            };
          } | null;
        } | null;
      }>(PULLS_QUERY, { owner, name, oid: sha });
      const object = data.repository?.object;
      if (!object) return undefined;
      const pulls: CommitPull[] = (object.associatedPullRequests?.nodes ?? []).flatMap((node) =>
        node
          ? [
              {
                number: node.number,
                title: node.title,
                url: node.url,
                ...(node.headRefName ? { headRefName: node.headRefName } : {}),
                merged: node.merged,
                mergedAt: node.mergedAt ?? null,
                ...(node.author?.login ? { author: node.author.login } : {}),
                ...(node.mergeCommit?.oid ? { mergeCommit: node.mergeCommit.oid } : {}),
                ...(node.baseRepository?.nameWithOwner ? { baseRepo: node.baseRepository.nameWithOwner } : {}),
                closingIssueLabels: (node.closingIssuesReferences?.nodes ?? []).map((issue) =>
                  (issue?.labels?.nodes ?? []).flatMap((label) => (label?.name ? [label.name] : []))
                ),
              },
            ]
          : []
      );
      // Only merged PRs are kept: an open PR may merge later, and a commit with none may still be in review.
      if (pulls.length && pulls.every((pull) => pull.merged)) store?.set(key, pulls);
      return pulls;
    },
  };
}
