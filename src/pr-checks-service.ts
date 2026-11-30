import type { Octokit } from '@octokit/rest';
import { githubCacheFor, githubRateLimit } from '../lib/github-client';
import {
  CheckHeadChanged,
  readChecksGraphQL,
  readWorkflowRunJobs,
  type RunJob,
  type WorkflowRunJobs,
} from './pr-checks-graphql';
import { forgetPushAccess, readPushAccess } from './repo-push-access';
import {
  checkKey,
  prChecksCacheKey,
  checkVersion,
  checkGroup,
  type CheckTarget,
  type PrChecks,
  type CheckSelection,
  type CheckDetails,
  type CheckLog,
  type PrCheck,
} from '../lib/pr-checks';
import { prActionTarget } from './pr-actions-service';
import { createGitHubWork, joinGitHubWork, type GitHubWork } from '../lib/github-scheduler';
const pending = new WeakMap<Octokit, Map<string, GitHubWork<PrChecks>>>();
function target(input: CheckTarget) {
  const parsed = prActionTarget(input.url);
  if (typeof input.headSha !== 'string' || !/^[a-f\d]{40}$/i.test(input.headSha))
    throw Error('The check revision is missing. Refresh the PR.');
  return parsed;
}
export async function readPrChecks(
  client: Octokit,
  input: CheckTarget,
  options: { cachedOnly?: boolean; force?: boolean } = {}
): Promise<PrChecks | undefined> {
  return (await readPrChecksBatch(client, [input], options))[0];
}

/**
 * Network read for the Checks view. A valid caller head is read directly, because the checks query
 * verifies the head itself. A moved head, a forced read or a missing head reads `head` first.
 */
export async function readCurrentPrChecks(
  client: Octokit,
  input: CheckTarget,
  options: { force?: boolean },
  head: (fresh: boolean) => Promise<string>
): Promise<PrChecks | undefined> {
  let moved = false;
  if (!options.force && typeof input.headSha === 'string' && /^[a-f\d]{40}$/i.test(input.headSha)) {
    try {
      return await readPrChecks(client, input, options);
    } catch (error) {
      if (!(error instanceof CheckHeadChanged)) throw error;
      moved = true;
    }
  }
  return readPrChecks(client, { url: input.url, headSha: await head(!!options.force || moved) }, options);
}

/** Local data only. The saved check list for one PR revision and whether a write marked it stale. */
export function savedPrChecks(client: Octokit, input: CheckTarget) {
  const saved = githubCacheFor(client)?.get(
    prChecksCacheKey(input),
    (v): v is PrChecks =>
      !!v &&
      typeof v === 'object' &&
      'checks' in v &&
      Array.isArray(v.checks) &&
      'checkedAt' in v &&
      typeof v.checkedAt === 'number'
  );
  return saved && { value: saved.value, revalidate: saved.revalidate };
}

export async function readPrChecksBatch(
  client: Octokit,
  inputs: CheckTarget[],
  options: { cachedOnly?: boolean; force?: boolean } = {}
): Promise<PrChecks[]> {
  const cache = githubCacheFor(client);
  let work = pending.get(client);
  if (!work) {
    work = new Map();
    pending.set(client, work);
  }
  const result: Promise<PrChecks | undefined>[] = [];
  const missing: CheckTarget[] = [];
  for (const input of new Map(inputs.map((input) => [checkKey(input), input])).values()) {
    target(input);
    const saved = cache?.get(
      prChecksCacheKey(input),
      (v): v is PrChecks => !!v && typeof v === 'object' && 'checks' in v && Array.isArray(v.checks) && 'checkedAt' in v
    );
    if (
      options.cachedOnly ||
      (!options.force && saved && !saved.revalidate && Date.now() - saved.value.checkedAt < 25_000)
    ) {
      result.push(Promise.resolve(saved?.value));
    } else {
      const current = work.get(checkKey(input));
      if (current) result.push(joinGitHubWork(current));
      else missing.push(input);
    }
  }
  for (let i = 0; i < missing.length; i += 5) {
    const batch = missing.slice(i, i + 5);
    const version = cache?.version();
    const job = createGitHubWork(() => readChecksGraphQL(client, batch));
    for (const [index, input] of batch.entries()) {
      const key = checkKey(input);
      const entry: GitHubWork<PrChecks> = {
        scope: job.scope,
        promise: job.promise
          .then((values) => {
            const value = values[index];
            if (cache?.version() === version) cache?.set(prChecksCacheKey(input), value);
            return value;
          })
          .finally(() => {
            if (work.get(key) === entry) work.delete(key);
          }),
      };
      work.set(key, entry);
      result.push(entry.promise);
    }
  }
  return (await Promise.all(result)).filter((value): value is PrChecks => !!value);
}
async function checkedRun(client: Octokit, input: CheckSelection) {
  const { owner, repo, pull_number } = target(input);
  const match = /^check:([1-9]\d*)$/.exec(input.id);
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw Error('Choose a GitHub check run.');
  const { data: run } = await client.checks.get({
    owner,
    repo,
    check_run_id: Number(match[1]),
    headers: { 'cache-control': 'no-cache' },
  });
  if (run.head_sha !== input.headSha) throw Error('This check belongs to a different commit. Open its results again.');
  return { owner, repo, pull_number, run };
}
function actionJob(url: string | null, owner: string, repo: string) {
  if (!url) return;
  try {
    const value = new URL(url);
    const match = /^\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)\/job\/(\d+)$/.exec(value.pathname);
    if (
      value.origin === 'https://github.com' &&
      match &&
      match[1].toLowerCase() === owner.toLowerCase() &&
      match[2].toLowerCase() === repo.toLowerCase()
    )
      return { runId: Number(match[3]), jobId: Number(match[4]) };
  } catch {
    /* No Actions job for this provider. */
  }
}
interface SavedCheckDetails {
  value: CheckDetails;
  version?: string;
  checkedAt: number;
  /** Saved from another job's run query, not read for this job. Check lists carry it only when it needs attention. */
  sibling?: boolean;
}
const detailWork = new WeakMap<Octokit, Map<string, GitHubWork<CheckDetails>>>();
const detailCacheKey = (input: CheckSelection) => `check-details:v1:${checkKey(input)}:${input.id}`;
function currentCheck(client: Octokit, input: CheckSelection) {
  return githubCacheFor(client)
    ?.get(
      prChecksCacheKey(input),
      (value): value is PrChecks =>
        !!value && typeof value === 'object' && 'checks' in value && Array.isArray(value.checks)
    )
    ?.value.checks.find((check) => check.id === input.id);
}
export function cachedCheckDetails(
  client: Octokit,
  input: CheckSelection,
  check = currentCheck(client, input),
  freshOnly = false
) {
  return savedCheckDetails(client, input, check, freshOnly)?.value;
}
function savedCheckDetails(client: Octokit, input: CheckSelection, check: PrCheck | undefined, freshOnly: boolean) {
  const saved = githubCacheFor(client)?.get(
    detailCacheKey(input),
    (value): value is SavedCheckDetails =>
      !!value &&
      typeof value === 'object' &&
      'checkedAt' in value &&
      typeof value.checkedAt === 'number' &&
      'value' in value &&
      !!value.value &&
      typeof value.value === 'object' &&
      'annotations' in value.value &&
      Array.isArray(value.value.annotations)
  );
  if (!saved || (check && saved.value.version !== checkVersion(check))) return;
  const { value, checkedAt } = saved.value;
  if (value.url !== input.url || value.headSha !== input.headSha || value.id !== input.id) return;
  const complete = check?.status === 'completed' && value.state?.status === 'completed' && !value.warning;
  const ttl = check?.status === 'completed' && value.warning ? 60_000 : 15_000;
  if (freshOnly && !complete && (saved.revalidate || Date.now() - checkedAt >= ttl)) return;
  return { value, sibling: saved.value.sibling === true };
}
/** Hydrate from local memory/SQLite only; never fetch on the renderer thread. */
export function withCachedCheckDetails(client: Octokit, snapshot: PrChecks): PrChecks {
  const details: Partial<Record<string, CheckDetails>> = {};
  let bytes = 0;
  for (const check of snapshot.checks) {
    const saved = savedCheckDetails(client, { ...snapshot, id: check.id }, check, false);
    // Jobs saved from another job's run query stay local unless they need attention; opening one reads them from
    // the cache without a request (#431).
    if (!saved || (saved.sibling && checkGroup(check) !== 'attention')) continue;
    const value = saved.value;
    bytes += Buffer.byteLength(JSON.stringify(value));
    if (bytes > 4_000_000) break;
    details[check.id] = value;
  }
  return { ...snapshot, details };
}
export function readCheckDetails(
  client: Octokit,
  input: CheckSelection,
  options: { force?: boolean } = {}
): Promise<CheckDetails> {
  target(input);
  const check = currentCheck(client, input);
  const saved = !options.force && cachedCheckDetails(client, input, check, true);
  if (saved) return Promise.resolve(saved);
  let work = detailWork.get(client);
  if (!work) {
    work = new Map();
    detailWork.set(client, work);
  }
  const version = check && checkVersion(check);
  const key = `${detailCacheKey(input)}:${version ?? ''}`;
  const existing = work.get(key);
  if (existing) return joinGitHubWork(existing);
  const cache = githubCacheFor(client),
    generation = cache?.version();
  const job = createGitHubWork(async () => {
    const value = await fetchCheckDetails(client, input, options.force === true);
    value.checkedAt = Date.now();
    const latest = currentCheck(client, input);
    if (generation === cache?.version() && (!latest || checkVersion(latest) === version))
      cache?.set(detailCacheKey(input), { value, version, checkedAt: value.checkedAt });
    return value;
  });
  work.set(key, job);
  void job.promise
    .finally(() => {
      if (work.get(key) === job) work.delete(key);
    })
    .catch(() => {});
  return job.promise;
}
/** The Actions job a check run is, by its job URL: only when the URL names this check run's own job. */
function ownJob(check: PrCheck | undefined, owner: string, repo: string) {
  if (check?.kind !== 'check' || !/^check:[1-9]\d*$/.test(check.id)) return;
  const job = actionJob(check.url, owner, repo);
  return job && job.jobId === Number(check.id.slice('check:'.length)) ? job : undefined;
}
const stateOf = (status: string | null | undefined): PrCheck['status'] =>
  status === 'completed' ? 'completed' : status === 'in_progress' ? 'in_progress' : 'queued';
// Repositories whose workflow-run URLs GraphQL did not resolve. Their checks read REST for a while (#431).
const RUN_QUERY_RETRY_MS = 10 * 60_000;
const runQueryOff = new WeakMap<Octokit, Map<string, number>>();
const runWork = new WeakMap<Octokit, Map<string, GitHubWork<RunRead | undefined>>>();
// Jobs a run query could not answer in full (more steps or annotations than it reads, or past its first 100 jobs),
// by run. They read REST without asking for the run again.
const runRest = new WeakMap<Octokit, Map<string, { at: number; ids: Set<string> }>>();
/**
 * Each job's own attempt. GraphQL has only the run's attempt; after "Re-run failed jobs" the jobs carried over from
 * an earlier attempt keep theirs. A first attempt needs no request. A later one lists the run's latest jobs from REST
 * once per run read; a job it does not list reads REST on its own (#431).
 */
async function noteAttempts(client: Octokit, owner: string, repo: string, run: WorkflowRunJobs) {
  if (run.attempt <= 1) {
    for (const job of run.jobs.values()) job.attempt = 1;
    return;
  }
  const attempts = new Map<number, number>();
  try {
    const { data } = await client.actions.listJobsForWorkflowRun({
      owner,
      repo,
      run_id: run.runId,
      filter: 'latest',
      per_page: 100,
      headers: { 'cache-control': 'no-cache' },
    });
    for (const job of data.jobs) attempts.set(job.id, job.run_attempt ?? 1);
  } catch {
    // Every job of this run then reads REST.
  }
  for (const job of run.jobs.values()) {
    job.attempt = attempts.get(job.id);
    if (job.attempt === undefined) job.complete = false;
  }
}
const UNAVAILABLE_JOB = 'Actions job details are unavailable. Check repository access, or open the job on GitHub.';
function runDetails(
  selection: CheckSelection,
  run: WorkflowRunJobs,
  job: RunJob,
  canRerun: boolean | undefined
): CheckDetails {
  return {
    ...selection,
    // The run query is newer than the check-list snapshot, as the REST job read was.
    state: {
      status: stateOf(job.status),
      conclusion: job.conclusion,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
    },
    title: job.title ?? job.name,
    summary: job.summary,
    text: job.text,
    annotations: job.annotations,
    job: {
      id: job.id,
      runId: run.runId,
      attempt: job.attempt ?? run.attempt,
      // GitHub's waiting, pending and requested show as queued, as a check's state does.
      status: stateOf(job.status),
      canRerun: canRerun === true,
      steps: job.steps.map((step) => ({ ...step, status: stateOf(step.status) })),
    },
    // Push access could not be read: no rerun, and the details are read again sooner (60 s TTL).
    ...(canRerun === undefined ? { warning: UNAVAILABLE_JOB } : {}),
  };
}
interface RunRead {
  run: WorkflowRunJobs;
  /** Undefined when push access could not be read. */
  canRerun?: boolean;
}
// Runs whose query failed for another reason, such as the network: their checks read REST for a minute.
const RUN_QUERY_FAILED_MS = 60_000;
const runFailed = new WeakMap<Octokit, Map<string, number>>();
/**
 * Every job of one workflow run in one GraphQL request, shared by every reader of that run while the saved check
 * list's jobs of the run are unchanged. A forced read starts its own. When it lands, the details of the run's other
 * jobs in the saved check list are saved too, so opening them needs no request. Each is saved under its job's
 * check-list version, with the same TTL and revalidation as a single check (#431).
 */
function readRunJobs(
  client: Octokit,
  target: CheckTarget,
  owner: string,
  repo: string,
  runId: number,
  force: boolean
): Promise<RunRead | undefined> {
  let work = runWork.get(client);
  if (!work) runWork.set(client, (work = new Map<string, GitHubWork<RunRead | undefined>>()));
  const cache = githubCacheFor(client),
    generation = cache?.version();
  const versions = new Map(
    (savedPrChecks(client, target)?.value.checks ?? [])
      .filter((check) => ownJob(check, owner, repo)?.runId === runId)
      .map((check) => [check.id, checkVersion(check)])
  );
  const runKey = `${checkKey(target)}:${runId}`,
    key = `${runKey}:${JSON.stringify([...versions])}`;
  const existing = !force && work.get(key);
  if (existing) return joinGitHubWork(existing);
  const turnOff = () => {
    let off = runQueryOff.get(client);
    if (!off) runQueryOff.set(client, (off = new Map<string, number>()));
    off.set(`${owner}/${repo}`.toLowerCase(), Date.now());
  };
  const job = createGitHubWork(async (): Promise<RunRead | undefined> => {
    let run: WorkflowRunJobs | undefined;
    try {
      run = await readWorkflowRunJobs(client, owner, repo, runId);
    } catch (error) {
      // GitHub says the run cannot be read (NOT_FOUND or FORBIDDEN, such as a token without Actions access): REST
      // reads this repository's checks for a while. Other failures, like the network, skip this run for a minute.
      const errors = (error as { errors?: { type?: string }[] }).errors;
      if (Array.isArray(errors) && errors.some((e) => e.type === 'NOT_FOUND' || e.type === 'FORBIDDEN')) turnOff();
      else if (!githubRateLimit(error)) {
        let failed = runFailed.get(client);
        if (!failed) runFailed.set(client, (failed = new Map<string, number>()));
        failed.set(runKey, Date.now());
        while (failed.size > 200) failed.delete(failed.keys().next().value as string);
      }
      throw error;
    }
    if (!run) {
      turnOff();
      return;
    }
    if (run.app !== 'github-actions' || run.headSha !== target.headSha) return { run };
    await noteAttempts(client, owner, repo, run);
    const canRerun = await readPushAccess(client, owner, repo).catch((error: unknown) => {
      if (githubRateLimit(error)) throw error;
      return undefined;
    });
    const checkedAt = Date.now(),
      rest = new Set<string>();
    let restRuns = runRest.get(client);
    if (!restRuns) runRest.set(client, (restRuns = new Map<string, { at: number; ids: Set<string> }>()));
    restRuns.set(runKey, { at: checkedAt, ids: rest });
    while (restRuns.size > 200) restRuns.delete(restRuns.keys().next().value as string);
    for (const [id, version] of versions) {
      const found = run.jobs.get(Number(id.slice('check:'.length)));
      if (!found?.complete) rest.add(id);
      const latest = currentCheck(client, { ...target, id });
      // Without push access the siblings are not saved: their rerun state would be a guess.
      if (
        canRerun === undefined ||
        !found?.complete ||
        generation !== cache?.version() ||
        !latest ||
        checkVersion(latest) !== version
      )
        continue;
      // A job that does not need attention is saved only when it has no output text: the run query reads every
      // job's summary and text, and check lists should not carry them for passed jobs. Others are read on opening.
      if (checkGroup(latest) !== 'attention' && (found.summary || found.text)) continue;
      const saved = githubCacheFor(client)?.get(
        detailCacheKey({ ...target, id }),
        (value): value is SavedCheckDetails => !!value && typeof value === 'object' && 'checkedAt' in value
      );
      // A job read for itself stays so: a newer sibling copy of the same version keeps its flag.
      const sibling = !(saved && saved.value.version === version && saved.value.sibling !== true);
      const value = { ...runDetails({ ...target, id }, run, found, canRerun), checkedAt };
      cache?.set(detailCacheKey({ ...target, id }), { value, version, checkedAt, sibling });
    }
    return { run, canRerun };
  });
  work.set(key, job);
  void job.promise
    .finally(() => {
      if (work.get(key) === job) work.delete(key);
    })
    .catch(() => {});
  return job.promise;
}
async function fetchCheckDetails(client: Octokit, input: CheckSelection, force: boolean): Promise<CheckDetails> {
  const { owner, repo } = target(input);
  const check = currentCheck(client, input);
  // A check run whose details URL points at some other Actions job is not that job: it reads REST.
  const action = ownJob(check, owner, repo);
  const now = Date.now();
  const off = runQueryOff.get(client)?.get(`${owner}/${repo}`.toLowerCase());
  const runKey = action && `${checkKey(input)}:${action.runId}`;
  const rest = runKey && runRest.get(client)?.get(runKey);
  const failed = runKey && runFailed.get(client)?.get(runKey);
  if (
    action &&
    (off === undefined || now - off >= RUN_QUERY_RETRY_MS) &&
    !(failed && now - failed < RUN_QUERY_FAILED_MS) &&
    !(rest && rest.ids.has(input.id) && now - rest.at < RUN_QUERY_RETRY_MS)
  ) {
    let read: RunRead | undefined;
    try {
      read = await readRunJobs(client, input, owner, repo, action.runId, force);
    } catch (error) {
      // A rate limit stops this read; REST would only meet the same limit. Otherwise REST reads the check below.
      if (githubRateLimit(error)) throw error;
    }
    const run = read?.run;
    if (run?.app === 'github-actions') {
      if (run.headSha !== input.headSha)
        throw Error('This check belongs to a different commit. Open its results again.');
      const found = run.jobs.get(Number(input.id.slice('check:'.length)));
      // A job past the first 100, or with more steps or annotations than one query reads, comes from REST.
      if (found?.complete) return runDetails(input, run, found, read?.canRerun);
    }
  }
  return fetchRestCheckDetails(client, input);
}
async function fetchRestCheckDetails(client: Octokit, input: CheckSelection): Promise<CheckDetails> {
  const { owner, repo, run } = await checkedRun(client, input);
  const result: CheckDetails = {
    ...input,
    state: {
      status: stateOf(run.status),
      conclusion: run.conclusion,
      startedAt: run.started_at,
      completedAt: run.completed_at,
    },
    title: run.output.title ?? run.name,
    summary: run.output.summary ?? '',
    text: run.output.text ?? '',
    annotations: [],
  };
  try {
    const annotations = await client.paginate(client.checks.listAnnotations, {
      owner,
      repo,
      check_run_id: run.id,
      per_page: 100,
    });
    result.annotations = annotations.map((a) => ({
      path: a.path,
      startLine: a.start_line,
      endLine: a.end_line,
      level: a.annotation_level ?? 'notice',
      title: a.title ?? '',
      message: a.message ?? '',
    }));
  } catch {
    result.warning = 'Annotations could not be loaded. Open the check on GitHub for the full result.';
  }
  const job = run.app?.slug === 'github-actions' ? actionJob(run.html_url ?? run.details_url, owner, repo) : undefined;
  if (job) {
    try {
      // Rerun permission is read once per repository (src/repo-push-access.ts), not per check.
      const [{ data: details }, canRerun] = await Promise.all([
        client.actions.getJobForWorkflowRun({
          owner,
          repo,
          job_id: job.jobId,
          headers: { 'cache-control': 'no-cache' },
        }),
        readPushAccess(client, owner, repo),
      ]);
      result.job = {
        id: details.id,
        runId: details.run_id,
        attempt: details.run_attempt ?? 1,
        status: details.status,
        canRerun,
        steps: (details.steps ?? []).map((s) => ({
          name: s.name,
          number: s.number,
          status: s.status,
          conclusion: s.conclusion,
          startedAt: s.started_at,
          completedAt: s.completed_at,
        })),
      };
      // The job response is newer than the check-list snapshot (and can be newer than checks.get).
      result.state = {
        status: stateOf(details.status),
        conclusion: details.conclusion,
        startedAt: details.started_at,
        completedAt: details.completed_at,
      };
    } catch {
      result.warning = UNAVAILABLE_JOB;
    }
  }
  return result;
}
// Logs of completed jobs never change: a re-run is a new check run. Kept in memory, newest last, so a log an Eager
// prediction read opens at once in Checks. Running jobs are never kept.
const LOG_MEMORY_BYTES = 12_000_000;
const logMemory = new WeakMap<Octokit, Map<string, CheckLog>>();
const logWork = new WeakMap<Octokit, Map<string, GitHubWork<CheckLog>>>();
const logKey = (input: CheckSelection) => `${input.url}@${input.headSha}:${input.id}`;
const logBytes = (log: CheckLog) => log.text.length * 2;
function rememberLog(client: Octokit, key: string, log: CheckLog) {
  let memory = logMemory.get(client);
  if (!memory) logMemory.set(client, (memory = new Map<string, CheckLog>()));
  memory.delete(key);
  memory.set(key, log);
  let bytes = [...memory.values()].reduce((sum, value) => sum + logBytes(value), 0);
  for (const [oldest, value] of memory) {
    if (bytes <= LOG_MEMORY_BYTES || oldest === key) break;
    memory.delete(oldest);
    bytes -= logBytes(value);
  }
}
/** A completed job's log already read, without a request. */
export function cachedCheckLog(client: Octokit, input: CheckSelection): CheckLog | undefined {
  const memory = logMemory.get(client);
  const log = memory?.get(logKey(input));
  if (log && memory) {
    memory.delete(logKey(input));
    memory.set(logKey(input), log);
  }
  return log;
}
/**
 * The job log Checks shows under "Job log", at most 2 MB. A completed job's log is read once; a reader that asks
 * while it is being read joins that read, so a prediction in flight becomes the user's read.
 */
export function readCheckLog(client: Octokit, input: CheckSelection): Promise<CheckLog> {
  const saved = cachedCheckLog(client, input);
  if (saved) return Promise.resolve(saved);
  let work = logWork.get(client);
  if (!work) logWork.set(client, (work = new Map<string, GitHubWork<CheckLog>>()));
  const key = logKey(input);
  const existing = work.get(key);
  if (existing) return joinGitHubWork(existing);
  const job = createGitHubWork(async () => {
    const log = await downloadCheckLog(client, input);
    if (currentCheck(client, input)?.status === 'completed') rememberLog(client, key, log);
    return log;
  });
  work.set(key, job);
  void job.promise
    .finally(() => {
      if (work.get(key) === job) work.delete(key);
    })
    .catch(() => {});
  return job.promise;
}
/**
 * Starts the log read of a completed Actions job when Checks selects it, beside its details, so "Load log" then opens
 * from memory or joins the read (#431). Nothing is shown until the reader asks. Running jobs are skipped: their logs
 * are not kept.
 */
export function prefetchCheckLog(client: Octokit, input: CheckSelection): Promise<void> {
  const check = currentCheck(client, input);
  if (check?.status !== 'completed' || checkGroup(check) !== 'attention' || cachedCheckLog(client, input))
    return Promise.resolve();
  const { owner, repo } = target(input);
  if (!ownJob(check, owner, repo)) return Promise.resolve();
  return readCheckLog(client, input).then(
    () => {},
    () => {}
  );
}
/**
 * Failing, completed Actions jobs of one workflow run, from a check list: the logs an Eager prediction reads.
 * Their check ids are what Checks passes to "Job log".
 */
export function failingRunJobs(snapshot: PrChecks, runId: number, limit: number): CheckSelection[] {
  const { owner, repo } = target(snapshot);
  return snapshot.checks
    .filter(
      (check) =>
        check.kind === 'check' &&
        check.status === 'completed' &&
        checkGroup(check) === 'attention' &&
        actionJob(check.url, owner, repo)?.runId === runId
    )
    .slice(0, Math.max(0, limit))
    .map((check) => ({ url: snapshot.url, headSha: snapshot.headSha, id: check.id }));
}
/** The Actions job of a check, from the saved check list (pinned to its head) or else from `checks.get`. */
async function logJob(client: Octokit, input: CheckSelection) {
  const { owner, repo } = target(input);
  const check = currentCheck(client, input);
  const saved =
    check?.kind === 'check' && /^check:[1-9]\d*$/.test(input.id) ? actionJob(check.url, owner, repo) : undefined;
  if (saved && saved.jobId === Number(input.id.slice('check:'.length))) return { owner, repo, job: saved };
  const { run } = await checkedRun(client, input);
  const job = run.app?.slug === 'github-actions' ? actionJob(run.html_url ?? run.details_url, owner, repo) : undefined;
  return { owner, repo, job };
}
async function downloadCheckLog(client: Octokit, input: CheckSelection): Promise<CheckLog> {
  const { owner, repo, job } = await logJob(client, input);
  if (!job) throw Error('Logs for this check are available from its provider.');
  const response = await client.actions.downloadJobLogsForWorkflowRun({
    owner,
    repo,
    job_id: job.jobId,
    request: { redirect: 'manual', cache: 'no-store' },
  });
  const location = response.headers.location;
  if (!location) throw Error('GitHub has not made these logs available. They may still be running or have expired.');
  const url = new URL(location);
  if (url.protocol !== 'https:' || !/(?:\.blob\.core\.windows\.net|\.githubusercontent\.com)$/.test(url.hostname))
    throw Error('Open GitHub to download these logs.');
  const logs = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!logs.ok || !logs.body) throw Error('Could not download the job log. Retry or open GitHub.');
  const reader = logs.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0,
    truncated = false;
  try {
    while (size < 2_000_000) {
      const { value, done } = await reader.read();
      if (done) break;
      const keep = value.subarray(0, Math.max(0, 2_000_000 - size));
      chunks.push(keep);
      size += keep.length;
      if (size >= 2_000_000) {
        truncated = true;
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return {
    text: Buffer.concat(chunks)
      .toString('utf8')
      // eslint-disable-next-line no-control-regex -- Strip terminal formatting from plain-text logs.
      .replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''),
    truncated,
  };
}
export async function rerunChecks(client: Octokit, input: CheckSelection & { mode: 'failed' | 'all' }) {
  // IPC inputs require runtime validation even when TypeScript callers use the union.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (input.mode !== 'failed' && input.mode !== 'all') throw Error('Choose which jobs to rerun.');
  const { owner, repo, pull_number, run } = await checkedRun(client, input);
  const job = run.app?.slug === 'github-actions' ? actionJob(run.html_url ?? run.details_url, owner, repo) : undefined;
  if (!job) throw Error('Re-run this check from its provider.');
  const [{ data: pr }, { data: workflow }] = await Promise.all([
    client.pulls.get({ owner, repo, pull_number, headers: { 'cache-control': 'no-cache' } }),
    client.actions.getWorkflowRun({ owner, repo, run_id: job.runId, headers: { 'cache-control': 'no-cache' } }),
  ]);
  if (pr.head.sha !== input.headSha || workflow.head_sha !== input.headSha)
    throw Error('New commits arrived. Open the latest results before rerunning jobs.');
  if (workflow.status !== 'completed') throw Error('This workflow is already queued or running.');
  try {
    if (input.mode === 'failed') await client.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: job.runId });
    else await client.actions.reRunWorkflow({ owner, repo, run_id: job.runId });
  } catch (error) {
    // GitHub refused the rerun: the saved push access is wrong, so the next read asks again.
    const status = (error as { status?: unknown }).status;
    if (status === 403 || status === 404) forgetPushAccess(client, owner, repo);
    throw error;
  }
  githubCacheFor(client)?.delete(prChecksCacheKey(input));
  githubCacheFor(client)?.delete(detailCacheKey(input));
}
