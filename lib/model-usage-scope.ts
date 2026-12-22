import { AsyncLocalStorage } from 'node:async_hooks';
import type { ModelCallKind, ModelCallOutcome, ModelCallRecord, ModelUsage, RunUsage, UsageFeature, UsageTarget } from './model-usage';

/**
 * What the model calls made here are for, carried through every await without threading it through each pass:
 *
 * - `feature` and its target (repository and PR, or worktree), set once at each entry point (`withUsageFeature`);
 * - `run`, the run whose calls are counted for its Activity line (`withRunUsage`).
 *
 * Every provider call writes one usage row with them (`beginModelCall`); a call outside any feature is `other`.
 */
interface UsageScope extends UsageTarget {
  feature?: UsageFeature;
  run?: RunUsage;
}
const scope = new AsyncLocalStorage<UsageScope>();

export function withRunUsage<T>(run: RunUsage, fn: () => T): T {
  return scope.run({ ...scope.getStore(), run }, fn);
}

/**
 * Runs `fn` outside any run: side work started during a run (a read for another view) is not counted in it. Its calls
 * are still recorded in the usage history, under the feature and target they run in.
 */
export function withoutRunUsage<T>(fn: () => T): T {
  const { run: _run, ...rest } = scope.getStore() ?? {};
  return scope.run(rest, fn);
}

/**
 * Runs `fn` as `feature`: an entry point's calls, however deep, are recorded under it. A target replaces the one
 * around it; without one, the target around it is kept (a pass inside an explanation keeps the explanation's PR). The
 * run around it is kept too, so an explanation's research or symbol notes still count in the explanation's run.
 */
export function withUsageFeature<T>(feature: UsageFeature, target: UsageTarget | undefined, fn: () => T): T {
  const outer = scope.getStore() ?? {};
  const where = target ?? { repo: outer.repo, prNumber: outer.prNumber, worktree: outer.worktree };
  return scope.run({ ...(outer.run ? { run: outer.run } : {}), ...where, feature }, fn);
}

/**
 * Runs `fn` under the feature around it, or `feature` when there is none: a pass shared by features (an explanation's
 * writers also write a proactive review, which is a briefing) keeps its caller's.
 */
export function withUsageFallback<T>(feature: UsageFeature, fn: () => T): T {
  return scope.getStore()?.feature ? fn() : withUsageFeature(feature, undefined, fn);
}

/** The feature calls made here are recorded under; `other` outside any. */
export function currentUsageFeature(): UsageFeature {
  return scope.getStore()?.feature ?? 'other';
}

/** Where each settled call's row goes: the usage history in the app (src/main.ts). Unset in tests and evals. */
let sink: ((row: ModelCallRecord) => void) | undefined;
export function setModelCallSink(next: ((row: ModelCallRecord) => void) | undefined) {
  sink = next;
}

export interface ModelCallStart {
  usageKind?: ModelCallKind;
  onUsage?: (usage: ModelUsage | undefined) => void;
  provider?: string;
  model?: string;
  /** The effort the CLI was asked for. */
  effort?: string;
  /** The call's signal: a call that fails once it is aborted was cancelled. */
  signal?: AbortSignal;
}

/** Whether an abort's reason says the call was stopped by a timeout or a limit, not by someone cancelling it. */
function stoppedByLimit(reason: unknown): boolean {
  if (!(reason instanceof Error)) return false;
  return reason.name === 'TimeoutError' || /\blimit\b|timed? ?out/i.test(reason.message);
}

/**
 * How a call ended: `cancelled` when it was cancelled (its signal aborted, an AbortError, or Gnosis's own
 * GNOSIS_CANCELLED); `failed` for any other error, including an abort by a timeout or a limit.
 */
export function outcomeOf(error: unknown, signal: AbortSignal | undefined): ModelCallOutcome {
  if (error === undefined) return 'ok';
  if (signal?.aborted) return stoppedByLimit(signal.reason) ? 'failed' : 'cancelled';
  if (stoppedByLimit(error)) return 'failed';
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return name === 'AbortError' || message.includes('GNOSIS_CANCELLED') ? 'cancelled' : 'failed';
}

/**
 * Called by the providers when a call starts. The run counts it as running until the returned function is called,
 * once the call ends, with what its CLI reported (undefined when nothing) and the error it ended with, if any, so the
 * run can wait for it to settle. The call's row goes to the usage history then: ok, failed or cancelled, with whatever
 * usage it reported. Only the first report counts.
 */
export function beginModelCall(options: ModelCallStart): (usage: ModelUsage | undefined, error?: unknown) => void {
  const context = scope.getStore();
  const kind = options.usageKind ?? 'other';
  const record = context?.run?.begin(kind);
  const started = Date.now();
  let done = false;
  return (usage, error) => {
    if (done) return;
    done = true;
    try {
      options.onUsage?.(usage);
    } catch (problem) {
      console.warn('[usage] onUsage failed:', problem);
    }
    record?.(usage);
    if (!sink) return;
    try {
      sink({
        at: started,
        provider: options.provider ?? 'unknown',
        model: options.model ?? 'unknown',
        ...(options.effort ? { effort: options.effort } : {}),
        feature: context?.feature ?? 'other',
        kind,
        ...(context?.repo ? { repo: context.repo } : {}),
        ...(context?.prNumber !== undefined ? { prNumber: context.prNumber } : {}),
        ...(context?.worktree ? { worktree: context.worktree } : {}),
        ...(context?.run ? { runId: context.run.id } : {}),
        ...usage,
        durationMs: Math.max(0, Date.now() - started),
        outcome: outcomeOf(error, options.signal),
      });
    } catch (problem) {
      console.warn('[usage] Could not record a model call:', problem instanceof Error ? problem.message : problem);
    }
  };
}

/** Waits until every call the run started has reported, or `capMs` passes: aborted calls take a moment to exit. */
export async function runUsageSettled(run: RunUsage, capMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([run.settled(), new Promise<void>((resolve) => (timer = setTimeout(resolve, capMs)))]);
  clearTimeout(timer);
}
