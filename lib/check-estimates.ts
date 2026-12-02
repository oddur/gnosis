import type { PrCheck } from './pr-checks';

/**
 * How long a running GitHub Actions job will take, from how long the same job took before.
 *
 * The history of one workflow holds, for each job, its durations in the last successful runs, one per run, newest
 * first. A matrix shard keeps its own history under its full name ("Browser (windows-latest 3/5)"), and the shards of a
 * run also count together under a pooled key ("Browser (windows-latest N/5)", their mean in that run), which a shard
 * with too few runs of its own falls back to. Durations run from the job's start, never from when it was queued.
 */
export interface WorkflowHistory {
  /** When the history was read from GitHub. */
  checkedAt: number;
  /** Runs on the PR's head branch, in the PR's head repository. */
  branch: Record<string, number[]>;
  /** Runs on the repository's default branch, read only when a requested job has too few runs on the head branch. */
  defaultBranch?: Record<string, number[]>;
}
/** Each workflow's history, by workflow ID. */
export type CheckHistory = Partial<Record<string, WorkflowHistory>>;
export interface CheckHistoryRequest {
  url: string;
  headSha: string;
  /** The PR's head branch, and the repository it is in (`owner/name`): a fork's, for a PR from a fork. */
  branch: string;
  headRepo: string;
  /** Each workflow with the names of its unfinished jobs: the ones that need an estimate. */
  workflows: { id: number; jobs: string[] }[];
}
/** The most workflows one request reads. */
export const MAX_HISTORY_WORKFLOWS = 20;
/** The most job names one request asks about per workflow. */
export const MAX_HISTORY_JOBS = 200;
/** Fewer runs than this give no estimate. */
export const MIN_SAMPLES = 3;
/** The most recent runs that count. */
export const MAX_SAMPLES = 10;
/** Each older run weighs this much of the one after it. */
const DECAY = 0.7;
/** A job running this many times its estimate is taking longer than usual. */
export const OVERDUE_FACTOR = 1.5;

/** A job's pooled history key: its name with a matrix shard such as `3/5` written as `N/5`. */
export function historyJobKey(name: string): string {
  return name
    .trim()
    .replace(/\b(\d+)\s*\/\s*(\d+)\b/g, (whole, index: string, total: string) =>
      Number(index) <= Number(total) ? `N/${total}` : whole
    );
}
/** The keys a job's estimate can come from, best first: its own name, then the pooled key of its shards. */
export function historyKeys(name: string): string[] {
  const own = name.trim(),
    pooled = historyJobKey(own);
  return pooled === own ? [own] : [own, pooled];
}

export interface HistoryJob {
  name: string;
  status?: string | null;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}
/**
 * Durations by key from runs listed newest first, one sample per run and key: a job's own name, and the mean of a
 * run's shards under their pooled key. Only successful jobs count: a failed, cancelled or timed-out job stopped early
 * or ran into a limit, so its time says nothing about a normal run.
 */
export function jobDurations(runs: readonly (readonly HistoryJob[])[]): Record<string, number[]> {
  const durations: Record<string, number[]> = {};
  for (const jobs of runs) {
    const samples = new Map<string, number>(),
      shards = new Map<string, number[]>();
    for (const job of jobs) {
      if (job.conclusion !== 'success' || (job.status && job.status !== 'completed')) continue;
      const start = Date.parse(job.startedAt ?? ''),
        end = Date.parse(job.completedAt ?? '');
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      const [own, pooled] = historyKeys(job.name);
      if (!samples.has(own)) samples.set(own, end - start);
      if (pooled) shards.set(pooled, [...(shards.get(pooled) ?? []), end - start]);
    }
    for (const [key, values] of shards)
      if (!samples.has(key)) samples.set(key, Math.round(values.reduce((a, b) => a + b, 0) / values.length));
    for (const [key, value] of samples) {
      const list = (durations[key] ??= []);
      if (list.length < MAX_SAMPLES) list.push(value);
    }
  }
  return durations;
}

/** Whether a branch's history has enough runs to estimate a job by this name. */
export const hasEnoughRuns = (durations: Record<string, number[]> | undefined, name: string) =>
  historyKeys(name).some((key) => (durations?.[key]?.length ?? 0) >= MIN_SAMPLES);

/**
 * The expected duration from samples, newest first: an exponentially weighted average of the last ten, where each
 * older sample weighs 0.7 of the next. When the samples spread widely (their range is more than half their median),
 * one slow or fast outlier would pull the average, so the median is used instead. Fewer than three samples: none.
 */
export function estimateDuration(samples: readonly number[]): number | undefined {
  const recent = samples.filter((value) => Number.isFinite(value) && value > 0).slice(0, MAX_SAMPLES);
  if (recent.length < MIN_SAMPLES) return;
  const sorted = [...recent].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  if (sorted[sorted.length - 1] - sorted[0] > median / 2) return median;
  let total = 0,
    weights = 0;
  for (const [index, value] of recent.entries()) {
    const weight = DECAY ** index;
    total += value * weight;
    weights += weight;
  }
  return Math.round(total / weights);
}

export interface CheckEstimate {
  expectedMs: number;
  samples: number;
  /** Which branch's runs gave the estimate. */
  source: 'branch' | 'default';
}
/** A GitHub Actions job, which has a workflow run; an external status or check app has none. */
export const isActionsJob = (check: Pick<PrCheck, 'kind' | 'workflowRun'>) =>
  check.kind === 'check' && !!check.workflowRun;

/**
 * The check's estimate from its workflow's history. The head branch comes first, then the default branch when the head
 * branch has fewer than three runs of the job. On each, the job's own runs come first, and the pooled runs of its
 * shards only when the shard itself has fewer than three, so a shard that always runs long keeps its own estimate.
 */
export function checkEstimate(
  check: Pick<PrCheck, 'kind' | 'name' | 'workflowRun'>,
  history: CheckHistory | undefined
): CheckEstimate | undefined {
  if (!isActionsJob(check) || !history) return;
  const workflow = history[String(check.workflowRun?.workflowId)];
  if (!workflow) return;
  const sources = [
    [workflow.branch, 'branch'],
    [workflow.defaultBranch, 'default'],
  ] as const;
  for (const [durations, source] of sources)
    for (const key of historyKeys(check.name)) {
      const samples = durations?.[key] ?? [];
      const expectedMs = samples.length >= MIN_SAMPLES ? estimateDuration(samples) : undefined;
      if (expectedMs !== undefined) return { expectedMs, samples: Math.min(samples.length, MAX_SAMPLES), source };
    }
}

export type CheckProgress =
  | { kind: 'running'; remainingMs: number; fraction: number; expectedMs: number }
  | { kind: 'overdue'; expectedMs: number };
/**
 * Where a running GitHub Actions job is against its estimate at `now`. A running job past 1.5 times its estimate is
 * overdue. A queued job gets no countdown and keeps its "Queued" label: GitHub doesn't say why it waits (a runner, an
 * environment approval, a concurrency group). External checks, and jobs without an estimate or a start time, have no
 * progress.
 */
export function checkProgress(
  check: Pick<PrCheck, 'kind' | 'status' | 'startedAt' | 'workflowRun'>,
  estimate: CheckEstimate | undefined,
  now: number
): CheckProgress | undefined {
  if (!isActionsJob(check) || check.status !== 'in_progress' || !estimate) return;
  const start = Date.parse(check.startedAt ?? '');
  if (!Number.isFinite(start)) return;
  const elapsed = Math.max(0, now - start);
  if (elapsed > estimate.expectedMs * OVERDUE_FACTOR) return { kind: 'overdue', expectedMs: estimate.expectedMs };
  return {
    kind: 'running',
    remainingMs: Math.max(0, estimate.expectedMs - elapsed),
    fraction: Math.min(1, elapsed / estimate.expectedMs),
    expectedMs: estimate.expectedMs,
  };
}

/** Whole minutes, at least one: "8 min", "1 h 5 min". */
export function formatMinutes(ms: number, round: (value: number) => number = Math.round): string {
  const minutes = Math.max(1, round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60),
    rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
/** The text for a progress state, lower case to follow a "·". */
export function progressText(progress: CheckProgress): string {
  if (progress.kind === 'overdue') return `taking longer than usual (usually ${formatMinutes(progress.expectedMs)})`;
  // Past its estimate but not yet overdue: no countdown below a minute that keeps saying "1 min".
  if (progress.remainingMs === 0) return `almost done (usually ${formatMinutes(progress.expectedMs)})`;
  return `~${formatMinutes(progress.remainingMs, Math.ceil)} left`;
}

/**
 * The PR header's summary: the longest time left of any running job with an estimate, or "taking longer than usual"
 * when every such job is overdue. Nothing when no running job has an estimate.
 */
export function checksRemaining(
  items: readonly { check: Pick<PrCheck, 'kind' | 'status' | 'startedAt' | 'workflowRun'>; estimate?: CheckEstimate }[],
  now: number
): string | undefined {
  let longest: number | undefined,
    overdue = false;
  for (const { check, estimate } of items) {
    const progress = checkProgress(check, estimate, now);
    if (progress?.kind === 'overdue') overdue = true;
    else if (progress?.kind === 'running') longest = Math.max(longest ?? 0, progress.remainingMs);
  }
  if (longest !== undefined) return longest === 0 ? 'almost done' : `~${formatMinutes(longest, Math.ceil)} left`;
  return overdue ? 'taking longer than usual' : undefined;
}
