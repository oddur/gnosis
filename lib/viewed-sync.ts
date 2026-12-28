/**
 * "Sync Viewed with GitHub" (Settings › Review): a file's Viewed mark in Gnosis and its "Viewed" box on github.com
 * follow each other. The sync runs in main (src/viewed-sync-service.ts); this module holds its rules, pure, so a table
 * test covers every case.
 *
 * Three states decide each file of a PR at its head:
 *
 * - `local`: whether Gnosis shows the file Viewed. Gnosis keeps the mark by the file's change (`changeContentKey`), so
 *   a new head that leaves the file's change alone keeps it, and a new change starts unviewed.
 * - `github`: the viewer's `viewerViewedState` for the path: VIEWED, UNVIEWED, or DISMISSED (viewed, then changed by
 *   a later push).
 * - `agreed`: the last state both sides agreed on, with the change key it was agreed at, kept per PR and viewer.
 *
 * The side that differs from `agreed` wins. With nothing agreed for this change (the first sync, or a new change), a
 * Viewed side wins: the sync never unmarks on GitHub what the user did not unmark in Gnosis. DISMISSED never wins:
 * it says the file changed since it was viewed on GitHub, and Gnosis's own mark is by change, so a file Gnosis shows
 * Viewed was viewed in this very change (as after a rebase that left it alone) and is marked on GitHub again.
 */

export type GitHubViewedState = 'VIEWED' | 'UNVIEWED' | 'DISMISSED';
export const GITHUB_VIEWED_STATES: readonly GitHubViewedState[] = ['VIEWED', 'UNVIEWED', 'DISMISSED'];

/** The state both sides last agreed on for one path: Viewed or not, at which change (`changeContentKey`). */
export interface AgreedViewed {
  viewed: boolean;
  key: string;
}

export interface ViewedStepInput {
  /** Gnosis shows the file Viewed at this head. */
  local: boolean;
  /** GitHub's state for the path, or undefined when unknown (not read, not listed, or an echo being ignored). */
  github: GitHubViewedState | undefined;
  agreed: AgreedViewed | undefined;
  /** The file's change at this head (`changeContentKey`). */
  key: string;
}

/**
 * What to do for one file: nothing, mark or unmark it on GitHub (`mark`, `unmark`), or set Gnosis's mark to GitHub's
 * (`pull-mark`, `pull-unmark`). `agreed` is the agreement to save now: set only when both sides already read the
 * same. After a write it is saved once GitHub accepted it; after a pull once Gnosis reports the mark.
 */
export type ViewedAction = 'none' | 'mark' | 'unmark' | 'pull-mark' | 'pull-unmark';
export interface ViewedStep {
  action: ViewedAction;
  agreed?: AgreedViewed;
}

export function step({ local, github, agreed, key }: ViewedStepInput): ViewedStep {
  if (github === undefined) return { action: 'none' };
  const remote = github === 'VIEWED';
  if (local === remote) return { action: 'none', agreed: { viewed: local, key } };
  // An agreement about another change says nothing about this one.
  const before = agreed && agreed.key === key ? agreed.viewed : undefined;
  if (local) {
    // DISMISSED: GitHub saw the file change since it was viewed there. Gnosis shows this change Viewed, so it was.
    if (github === 'DISMISSED') return { action: 'mark' };
    // UNVIEWED after an agreed Viewed: the user unmarked it on GitHub.
    return { action: before === true ? 'pull-unmark' : 'mark' };
  }
  // GitHub reads VIEWED and Gnosis does not: Gnosis was unmarked after the agreement, or GitHub was marked.
  return { action: before === true ? 'unmark' : 'pull-mark' };
}

/** GitHub's mutations per request, as aliases of one GraphQL call. */
export const VIEWED_WRITE_BATCH = 40;
/** Local changes wait this long for more before they are written, so a run of clicks is one request. */
export const VIEWED_WRITE_DEBOUNCE_MS = 1_000;
/** GitHub is read again at most this often per 100 files of a PR. */
export const VIEWED_READ_INTERVAL_MS = 10_000;
/** After a write, a read that disagrees with it for that path is ignored this long: GitHub can answer from before it. */
export const VIEWED_ECHO_MS = 30_000;
/** After an error or a rate limit, the sync waits this long, doubling each time up to the maximum. */
export const VIEWED_BACKOFF_MIN_MS = 60_000;
export const VIEWED_BACKOFF_MAX_MS = 5 * 60_000;
/** GitHub lists at most 3,000 files of a PR, 100 per page. */
export const VIEWED_READ_PAGES = 30;

/** How long a PR of `files` files waits between reads. */
export const readIntervalMs = (files: number) => VIEWED_READ_INTERVAL_MS * Math.max(1, Math.ceil(files / 100));
/** The next back-off after `previous` (none yet: the minimum). */
export const nextBackoffMs = (previous: number | undefined) =>
  previous === undefined ? VIEWED_BACKOFF_MIN_MS : Math.min(VIEWED_BACKOFF_MAX_MS, previous * 2);

/** The writes in groups of at most `size`, in order. */
export function writeBatches<T>(writes: readonly T[], size = VIEWED_WRITE_BATCH): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < writes.length; i += size) batches.push(writes.slice(i, i + size));
  return batches;
}

export interface ViewedWrite {
  path: string;
  viewed: boolean;
}
/**
 * One GraphQL mutation for a batch: an alias per path (`w0`, `w1`, …), each marking or unmarking it for the viewer.
 * Paths travel as variables, never in the query text.
 */
export function viewedMutation(writes: readonly ViewedWrite[]): { query: string; variables: Record<string, string> } {
  if (writes.length > VIEWED_WRITE_BATCH) throw new Error(`At most ${VIEWED_WRITE_BATCH} Viewed writes per request.`);
  const variables: Record<string, string> = {};
  const params = ['$pr: ID!'];
  const fields = writes.map((write, i) => {
    variables[`p${i}`] = write.path;
    params.push(`$p${i}: String!`);
    const name = write.viewed ? 'markFileAsViewed' : 'unmarkFileAsViewed';
    return `w${i}: ${name}(input: { pullRequestId: $pr, path: $p${i} }) { clientMutationId }`;
  });
  return { query: `mutation(${params.join(', ')}) { ${fields.join(' ')} }`, variables };
}

/** One page of a PR's files with the viewer's Viewed state, and the PR's id and head. */
export const VIEWED_READ_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      headRefOid
      files(first: 100, after: $after) {
        nodes { path viewerViewedState }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;
/** The PR's head alone, checked just before a write. */
export const VIEWED_HEAD_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid } }
}`;

export interface ViewedReadPage {
  id: string;
  headSha: string;
  files: { path: string; state: GitHubViewedState }[];
  next?: string;
}
/** One page of `VIEWED_READ_QUERY`'s answer, or undefined when it is not one. Unknown states are left out. */
export function parseViewedPage(data: unknown): ViewedReadPage | undefined {
  const pr = (data as { repository?: { pullRequest?: unknown } } | null)?.repository?.pullRequest as
    | {
        id?: unknown;
        headRefOid?: unknown;
        files?: { nodes?: unknown; pageInfo?: { hasNextPage?: unknown; endCursor?: unknown } } | null;
      }
    | null
    | undefined;
  if (!pr || typeof pr.id !== 'string' || typeof pr.headRefOid !== 'string') return undefined;
  const nodes = Array.isArray(pr.files?.nodes) ? (pr.files.nodes as unknown[]) : [];
  const files = nodes.flatMap((node) => {
    const { path, viewerViewedState } = (node ?? {}) as { path?: unknown; viewerViewedState?: unknown };
    return typeof path === 'string' && GITHUB_VIEWED_STATES.includes(viewerViewedState as GitHubViewedState)
      ? [{ path, state: viewerViewedState as GitHubViewedState }]
      : [];
  });
  const info = pr.files?.pageInfo;
  const next = info?.hasNextPage === true && typeof info.endCursor === 'string' ? info.endCursor : undefined;
  return { id: pr.id, headSha: pr.headRefOid, files, next };
}

/**
 * GitHub refused because the sign-in may not change this PR's Viewed state: a token without `repo` (or
 * `public_repo`), a fine-grained token without pull request write access, or an app not allowed on the repository.
 * The sync then stops writing for that repository and asks through the scope prompt; it never retries in a loop.
 */
export function isViewedAccessError(error: unknown): boolean {
  const e = error as { status?: number; type?: unknown; message?: unknown; errors?: { type?: unknown; message?: unknown }[] } | null;
  if (!e) return false;
  // `type` alone: one alias's error from an aliased answer (lib/github-graphql-batch.ts keeps GitHub's type on it).
  const types = [e.type, ...(Array.isArray(e.errors) ? e.errors.map((item) => item?.type) : [])];
  if (types.some((type) => type === 'FORBIDDEN' || type === 'INSUFFICIENT_SCOPES')) return true;
  const text = [e.message, ...(Array.isArray(e.errors) ? e.errors.map((item) => item?.message) : [])]
    .filter((value): value is string => typeof value === 'string')
    .join('\n');
  const headers = (error as { response?: { headers?: Record<string, unknown> } }).response?.headers ?? {};
  if (/rate limit|abuse/i.test(text) || String(headers['x-ratelimit-remaining']) === '0' || headers['retry-after'])
    return false;
  return (
    e.status === 403 ||
    /resource not accessible|insufficient[_ ]scopes|has not been granted the required scopes|must have push access|not have permission|correct permissions/i.test(
      text
    )
  );
}

/** Thrown by a read when GitHub has no such PR (deleted, moved, or not listed): the sync stops following it. */
export class ViewedPrGoneError extends Error {
  constructor(message = 'GitHub did not list this PR’s Viewed files.') {
    super(message);
    this.name = 'ViewedPrGoneError';
  }
}
/** GitHub has no such PR, or answered without one: following it again would only fail again. */
export function isViewedPrGone(error: unknown): boolean {
  const e = error as { name?: unknown; status?: number; type?: unknown; errors?: { type?: unknown }[] } | null;
  if (!e) return false;
  return (
    e.name === 'ViewedPrGoneError' ||
    e.status === 404 ||
    e.type === 'NOT_FOUND' ||
    (Array.isArray(e.errors) && e.errors.some((item) => item?.type === 'NOT_FOUND'))
  );
}

/** Main → renderer: set these files' marks to GitHub's, at this head. Each names the change it was decided for. */
export interface ViewedPull {
  url: string;
  headSha: string;
  files: { path: string; key: string; viewed: boolean }[];
}
/** Renderer → main: what Gnosis shows for one PR at its head. `view` when the reader just opened or refreshed it. */
export interface ViewedReport {
  url: string;
  baseSha: string;
  headSha: string;
  files: { path: string; key: string; viewed: boolean }[];
  view?: boolean;
}
/** Main → renderer: the sync's state, for the quiet note in Settings. */
export interface ViewedSyncStatus {
  /** Repositories (`owner/name`) where GitHub refused a Viewed write for lack of access. */
  needsAccess: string[];
  /** The sync is waiting after an error or a rate limit, until this time. */
  backoffUntil?: number;
}

/** A report from the renderer, or undefined when it is not one: a github.com PR, SHAs, at most 3,000 files. */
export function validViewedReport(value: unknown): ViewedReport | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { url, baseSha, headSha, files, view } = value as Partial<ViewedReport>;
  if (typeof url !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url)) return undefined;
  if (typeof baseSha !== 'string' || typeof headSha !== 'string' || !/^[0-9a-f]{40}$/.test(headSha)) return undefined;
  if (!Array.isArray(files)) return undefined;
  const clean = files
    .filter(
      (file): file is ViewedReport['files'][number] =>
        !!file &&
        typeof file.path === 'string' &&
        !!file.path &&
        file.path.length < 4096 &&
        typeof file.key === 'string' &&
        file.key.length < 8192 &&
        typeof file.viewed === 'boolean'
    )
    .slice(0, 3000)
    .map(({ path, key, viewed }) => ({ path, key, viewed }));
  return { url, baseSha, headSha, files: clean, view: view === true };
}
