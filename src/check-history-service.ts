import type { Octokit } from '@octokit/rest';
import { githubCacheFor } from '../lib/github-client';
import {
  jobDurations,
  MAX_HISTORY_WORKFLOWS,
  MIN_SAMPLES,
  type CheckHistory,
  type CheckHistoryRequest,
  type WorkflowHistory,
} from '../lib/check-estimates';

/** One history read per repository, workflow and branch an hour. */
export const HISTORY_TTL = 60 * 60_000;
/** The default branch's name changes rarely. */
const DEFAULT_BRANCH_TTL = 24 * 60 * 60_000;
/** Completed runs read per branch: one runs request and one jobs request each. */
export const HISTORY_RUNS = 8;

/** Where history is kept between reads. The app's GitHub cache, which is saved on disk. */
export interface HistoryStore {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}
interface Saved<T> {
  at: number;
  value: T;
}
const isSaved = (value: unknown): value is Saved<unknown> =>
  !!value && typeof value === 'object' && 'at' in value && typeof value.at === 'number' && 'value' in value;
const isDurations = (value: unknown): value is Record<string, number[]> =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.values(value).every(
    (list) => Array.isArray(list) && list.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
  );
function cacheStore(client: Octokit): HistoryStore | undefined {
  const cache = githubCacheFor(client);
  return cache && { get: (key) => cache.get(key, isSaved)?.value, set: (key, value) => cache.set(key, value) };
}

const pending = new WeakMap<Octokit, Map<string, Promise<unknown>>>();
/** A saved value younger than `ttl`, or one read now. Reads of one key at the same time share one request. Failed
 * reads are not saved. */
async function cached<T>(
  client: Octokit,
  store: HistoryStore | undefined,
  key: string,
  ttl: number,
  now: () => number,
  valid: (value: unknown) => value is T,
  read: () => Promise<T>
): Promise<{ value: T; at: number }> {
  const saved = store?.get(key);
  if (isSaved(saved) && valid(saved.value) && saved.at <= now() && now() - saved.at < ttl)
    return { value: saved.value, at: saved.at };
  let work = pending.get(client);
  if (!work) pending.set(client, (work = new Map<string, Promise<unknown>>()));
  const current = work.get(key) as Promise<{ value: T; at: number }> | undefined;
  if (current) return current;
  const job = read().then((value) => {
    const at = now();
    store?.set(key, { at, value } satisfies Saved<T>);
    return { value, at };
  });
  work.set(key, job);
  const map = work;
  void job
    .finally(() => {
      if (map.get(key) === job) map.delete(key);
    })
    .catch(() => {});
  return job;
}

function repository(url: string) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/[1-9]\d*$/.exec(url);
  if (!match) throw new Error('Choose a valid GitHub pull request.');
  return { owner: match[1], repo: match[2] };
}

/** The durations of each job in a workflow's last completed runs on one branch, newest run first. */
async function branchDurations(client: Octokit, owner: string, repo: string, workflowId: number, branch: string) {
  const { data } = await client.actions.listWorkflowRuns({
    owner,
    repo,
    workflow_id: workflowId,
    branch,
    status: 'completed',
    exclude_pull_requests: true,
    per_page: HISTORY_RUNS,
  });
  const runs = data.workflow_runs
    .filter((run) => run.head_branch === branch)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)
    .slice(0, HISTORY_RUNS);
  const jobs = await Promise.all(
    runs.map(async (run) => {
      const { data } = await client.actions.listJobsForWorkflowRun({
        owner,
        repo,
        run_id: run.id,
        filter: 'latest',
        per_page: 100,
      });
      return data.jobs.map((job) => ({
        name: job.name,
        status: job.status,
        conclusion: job.conclusion,
        startedAt: job.started_at,
        completedAt: job.completed_at ?? null,
      }));
    })
  );
  return jobDurations(jobs);
}

/** Whether a branch's history gives every job it ran enough samples, so the default branch is not needed. */
const enough = (durations: Record<string, number[]>) => {
  const lists = Object.values(durations);
  return lists.length > 0 && lists.every((list) => list.length >= MIN_SAMPLES);
};

/**
 * The run history of each requested workflow: its jobs' durations on the PR's head branch, and on the repository's
 * default branch when the head branch has fewer than three samples of a job. Each branch is read from GitHub at most
 * once an hour and saved in the GitHub cache, so a running check never makes another request. A workflow whose
 * history cannot be read is left out: it gets no estimate.
 */
export async function readCheckHistory(
  client: Octokit,
  input: CheckHistoryRequest,
  options: { now?: () => number; store?: HistoryStore } = {}
): Promise<CheckHistory> {
  const { owner, repo } = repository(input.url);
  const now = options.now ?? Date.now;
  const store = 'store' in options ? options.store : cacheStore(client);
  const branch = input.branch;
  const ids = [...new Set(input.workflowIds.filter((id) => Number.isSafeInteger(id) && id > 0))].slice(
    0,
    MAX_HISTORY_WORKFLOWS
  );
  const history = (name: string, workflowId: number) =>
    cached(
      client,
      store,
      `workflow-history:v1:${owner}/${repo}:${workflowId}:${name}`,
      HISTORY_TTL,
      now,
      isDurations,
      () => branchDurations(client, owner, repo, workflowId, name)
    );
  const defaultBranch = () =>
    cached(
      client,
      store,
      `repo-default-branch:v1:${owner}/${repo}`,
      DEFAULT_BRANCH_TTL,
      now,
      (value): value is string => typeof value === 'string' && value.length > 0,
      async () => (await client.repos.get({ owner, repo })).data.default_branch
    ).then((saved) => saved.value);
  const result: CheckHistory = {};
  await Promise.all(
    ids.map(async (workflowId) => {
      try {
        const own = await history(branch, workflowId);
        const entry: WorkflowHistory = { checkedAt: own.at, branch: own.value };
        if (!enough(own.value)) {
          const name = await defaultBranch();
          if (name !== branch) entry.defaultBranch = (await history(name, workflowId)).value;
        }
        result[String(workflowId)] = entry;
      } catch {
        /* No history: this workflow's checks show no estimate. */
      }
    })
  );
  return result;
}
