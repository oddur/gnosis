import { AsyncLocalStorage } from 'node:async_hooks';
import type { ModelCallKind, ModelUsage, RunUsage } from './model-usage';

/**
 * The run whose model calls are being counted: every provider call made inside `withRunUsage`, however deep, is
 * recorded to it without threading a callback through each pass. Calls outside a run are not counted.
 */
const scope = new AsyncLocalStorage<RunUsage>();

export function withRunUsage<T>(run: RunUsage, fn: () => T): T {
  return scope.run(run, fn);
}

/** Runs `fn` outside any run: side work started during a run (a read for another view) is not counted in it. */
export function withoutRunUsage<T>(fn: () => T): T {
  return scope.exit(fn);
}

/**
 * Called by the providers when a call starts. The run counts it as running until the returned function is called,
 * once the call ends, with what its CLI reported (undefined when nothing), so the run can wait for it to settle.
 */
export function beginModelCall(options: {
  usageKind?: ModelCallKind;
  onUsage?: (usage: ModelUsage | undefined) => void;
}): (usage: ModelUsage | undefined) => void {
  const record = scope.getStore()?.begin(options.usageKind ?? 'other');
  return (usage) => {
    try {
      options.onUsage?.(usage);
    } catch (error) {
      console.warn('[usage] onUsage failed:', error);
    }
    record?.(usage);
  };
}

/** Waits until every call the run started has reported, or `capMs` passes: aborted calls take a moment to exit. */
export async function runUsageSettled(run: RunUsage, capMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([run.settled(), new Promise<void>((resolve) => (timer = setTimeout(resolve, capMs)))]);
  clearTimeout(timer);
}
