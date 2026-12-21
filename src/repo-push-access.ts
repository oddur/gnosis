import type { Octokit } from '@octokit/rest';

/**
 * Whether the viewer can push to a repository, which is what lets Checks rerun jobs. GraphQL reads it as
 * `viewerPermission` beside the check list and the workflow-run query, so check details need no `repos.get` per
 * check. A repository GraphQL could not answer for is read from REST once, then kept for `PUSH_ACCESS_TTL_MS`.
 */
export const PUSH_ACCESS_TTL_MS = 10 * 60_000;
const known = new WeakMap<Octokit, Map<string, { push: boolean; at: number }>>();
const reading = new WeakMap<Octokit, Map<string, Promise<boolean>>>();
const repoKey = (owner: string, repo: string) => `${owner.toLowerCase()}/${repo.toLowerCase()}`;

/** `viewerPermission` as GraphQL returns it. Null or an unknown value leaves the saved answer alone. */
export function notePushAccess(client: Octokit, owner: string, repo: string, permission: unknown) {
  if (typeof permission !== 'string') return;
  const value = permission.toUpperCase();
  const push = ['ADMIN', 'MAINTAIN', 'WRITE'].includes(value);
  if (!push && !['READ', 'TRIAGE', 'MODERATE', 'TRIAGE_PLUS'].includes(value)) return;
  let map = known.get(client);
  if (!map) known.set(client, (map = new Map<string, { push: boolean; at: number }>()));
  map.set(repoKey(owner, repo), { push, at: Date.now() });
}

/** A saved, fresh answer, without a request. */
export function cachedPushAccess(client: Octokit, owner: string, repo: string): boolean | undefined {
  const saved = known.get(client)?.get(repoKey(owner, repo));
  return saved && Date.now() - saved.at < PUSH_ACCESS_TTL_MS ? saved.push : undefined;
}

/** The saved answer, or one coalesced `repos.get` for the repository. */
export function readPushAccess(client: Octokit, owner: string, repo: string): Promise<boolean> {
  const saved = cachedPushAccess(client, owner, repo);
  if (saved !== undefined) return Promise.resolve(saved);
  let work = reading.get(client);
  if (!work) reading.set(client, (work = new Map<string, Promise<boolean>>()));
  const key = repoKey(owner, repo);
  const current = work.get(key);
  if (current) return current;
  const read = client.repos
    .get({ owner, repo })
    .then(({ data }) => {
      const push = !!data.permissions?.push;
      let map = known.get(client);
      if (!map) known.set(client, (map = new Map<string, { push: boolean; at: number }>()));
      map.set(key, { push, at: Date.now() });
      return push;
    })
    .finally(() => {
      if (work.get(key) === read) work.delete(key);
    });
  work.set(key, read);
  return read;
}

/** GitHub refused a write that needs push access: the next read asks again. */
export function forgetPushAccess(client: Octokit, owner: string, repo: string) {
  known.get(client)?.delete(repoKey(owner, repo));
}
