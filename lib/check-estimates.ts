import type { PrCheck } from './pr-checks';

/**
 * How long a running GitHub Actions job will take, from how long the same job took before.
 *
 * The history of one workflow holds, for each job, the durations of its last successful runs, newest first. A job is
 * keyed by its name with a matrix shard normalized, so "Browser (windows-latest 3/5)" and "… 4/5" share one history.
 * Durations run from the job's start, never from when it was queued.
 */
export interface WorkflowHistory {
  /** When the history was read from GitHub. */
  checkedAt: number;
  /** Runs on the PR's head branch. */
  branch: Record<string, number[]>;
  /** Runs on the repository's default branch, read only when the head branch has too few. */
  defaultBranch?: Record<string, number[]>;
}
/** Each workflow's history, by workflow ID. */
export type CheckHistory = Partial<Record<string, WorkflowHistory>>;
export interface CheckHistoryRequest {
  url: string;
  headSha: string;
  /** The PR's head branch. */
  branch: string;
  workflowIds: number[];
}
/** The most workflows one request reads. */
export const MAX_HISTORY_WORKFLOWS = 20;
/** Fewer samples than this give no estimate. */
export const MIN_SAMPLES = 3;
/** The most recent samples that count. */
export const MAX_SAMPLES = 10;
/** Each older sample weighs this much of the one after it. */
const DECAY = 0.7;
/** A job running this many times its estimate is taking longer than usual. */
export const OVERDUE_FACTOR = 1.5;

/** A job's history key: its name with a matrix shard such as `3/5` written as `N/5`. */
export function historyJobKey(name: string): string {
  return name
    .trim()
    .replace(/\b(\d+)\s*\/\s*(\d+)\b/g, (whole, index: string, total: string) =>
      Number(index) <= Number(total) ? `N/${total}` : whole
    );
}

export interface HistoryJob {
  name: string;
  status?: string | null;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}
/**
 * Durations by job key from runs listed newest first. Only successful jobs count: a failed, cancelled or timed-out job
 * stopped early or ran into a limit, so its time says nothing about a normal run.
 */
export function jobDurations(runs: readonly (readonly HistoryJob[])[]): Record<string, number[]> {
  const durations: Record<string, number[]> = {};
  for (const jobs of runs)
    for (const job of jobs) {
      if (job.conclusion !== 'success' || (job.status && job.status !== 'completed')) continue;
      const start = Date.parse(job.startedAt ?? ''),
        end = Date.parse(job.completedAt ?? '');
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      const key = historyJobKey(job.name);
      const list = (durations[key] ??= []);
      if (list.length < MAX_SAMPLES) list.push(end - start);
    }
  return durations;
}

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

/** The check's estimate from its workflow's history: the head branch's runs, or the default branch's when the head
 * branch has fewer than three. */
export function checkEstimate(
  check: Pick<PrCheck, 'kind' | 'name' | 'workflowRun'>,
  history: CheckHistory | undefined
): CheckEstimate | undefined {
  if (!isActionsJob(check) || !history) return;
  const workflow = history[String(check.workflowRun?.workflowId)];
  if (!workflow) return;
  const key = historyJobKey(check.name);
  const branch = workflow.branch[key] ?? [];
  const fallback = workflow.defaultBranch?.[key] ?? [];
  const [samples, source] = branch.length >= MIN_SAMPLES ? [branch, 'branch' as const] : [fallback, 'default' as const];
  const expectedMs = estimateDuration(samples);
  return expectedMs === undefined ? undefined : { expectedMs, samples: Math.min(samples.length, MAX_SAMPLES), source };
}

export type CheckProgress =
  | { kind: 'waiting' }
  | { kind: 'running'; remainingMs: number; fraction: number; expectedMs: number }
  | { kind: 'overdue'; expectedMs: number };
/**
 * Where a GitHub Actions job is against its estimate at `now`. A queued job waits for a runner and gets no countdown.
 * A running job past 1.5 times its estimate is overdue. External checks, and running jobs without an estimate or a
 * start time, have no progress.
 */
export function checkProgress(
  check: Pick<PrCheck, 'kind' | 'status' | 'startedAt' | 'workflowRun'>,
  estimate: CheckEstimate | undefined,
  now: number
): CheckProgress | undefined {
  if (!isActionsJob(check)) return;
  if (check.status === 'queued') return { kind: 'waiting' };
  if (check.status !== 'in_progress' || !estimate) return;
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
  if (progress.kind === 'waiting') return 'waiting for runner';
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
