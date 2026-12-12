/**
 * Live Changes refresh (docs/terminal.md): once a worktree's terminals have been quiet for 1.5 s, check the worktree on
 * disk, at most once every 5 s. Output that keeps coming keeps pushing the check back.
 */
export const TERMINAL_QUIET_MS = 1_500;
export const TERMINAL_REFRESH_GAP_MS = 5_000;

export interface QuietRefreshTimers {
  now(): number;
  set(callback: () => void, ms: number): unknown;
  clear(timer: unknown): void;
}
const realTimers: QuietRefreshTimers = {
  now: () => Date.now(),
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export function createQuietRefresh(
  run: () => void,
  {
    quietMs = TERMINAL_QUIET_MS,
    gapMs = TERMINAL_REFRESH_GAP_MS,
    timers = realTimers,
  }: { quietMs?: number; gapMs?: number; timers?: QuietRefreshTimers } = {}
) {
  let lastOutput = -Infinity;
  let lastRun = -Infinity;
  let pending = false;
  let timer: unknown;
  let disposed = false;
  const due = () => Math.max(lastOutput + quietMs, lastRun + gapMs);
  const schedule = () => {
    if (timer !== undefined) timers.clear(timer);
    timer = timers.set(fire, Math.max(0, due() - timers.now()));
  };
  function fire() {
    timer = undefined;
    if (disposed || !pending) return;
    if (timers.now() < due()) {
      schedule();
      return;
    }
    pending = false;
    lastRun = timers.now();
    run();
  }
  return {
    /** The terminal printed something. */
    output() {
      if (disposed) return;
      lastOutput = timers.now();
      pending = true;
      // A timer already set fires, sees the later output and sets itself again: no timer churn per chunk.
      if (timer === undefined) schedule();
    },
    dispose() {
      disposed = true;
      if (timer !== undefined) timers.clear(timer);
      timer = undefined;
    },
  };
}
