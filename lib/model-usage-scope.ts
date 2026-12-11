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

/** Called by the providers once a call ends, with what its CLI reported (undefined when nothing). */
export function reportModelUsage(
  options: { usageKind?: ModelCallKind; onUsage?: (usage: ModelUsage | undefined) => void },
  usage: ModelUsage | undefined
): void {
  try {
    options.onUsage?.(usage);
  } catch (error) {
    console.warn('[usage] onUsage failed:', error);
  }
  scope.getStore()?.record(options.usageKind ?? 'other', usage);
}
