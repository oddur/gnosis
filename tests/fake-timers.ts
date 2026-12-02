import { afterEach, beforeEach, mock } from 'node:test';

/** One real turn of the event loop: every promise chain that does not wait on a timer or I/O has finished. */
export const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Fake `setTimeout` for every test in the file (`node:test` mock timers), plus `settle`, which runs the code under test
 * to rest: it runs each timer it set, at once, and every promise that follows, until no timer is left. Nothing waits
 * on real time, so a debounce, a coalescing delay or a yield between slices takes no time and always runs in order.
 *
 * For code whose work is promises and timers only. Code that waits on real I/O needs its own condition.
 */
export function useFakeTimers() {
  const pending = new Set<unknown>();
  let restore: (() => void) | undefined;
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const fakeSet = globalThis.setTimeout;
    const fakeClear = globalThis.clearTimeout;
    const set = (callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const id: unknown = fakeSet(() => {
        pending.delete(id);
        callback(...args);
      }, ms);
      pending.add(id);
      return id;
    };
    globalThis.setTimeout = set as unknown as typeof setTimeout;
    globalThis.clearTimeout = ((id: unknown) => {
      pending.delete(id);
      fakeClear(id as Parameters<typeof clearTimeout>[0]);
    }) as typeof clearTimeout;
    restore = () => {
      globalThis.setTimeout = fakeSet;
      globalThis.clearTimeout = fakeClear;
    };
  });
  afterEach(() => {
    restore?.();
    restore = undefined;
    pending.clear();
    mock.timers.reset();
  });
  return {
    /** Runs every timer and the promises they start, until none is left. */
    settle: async () => {
      for (let round = 0; round < 10_000; round++) {
        await drain();
        if (!pending.size) return;
        mock.timers.runAll();
      }
      throw new Error(`Still scheduling timers after 10000 rounds: ${pending.size} pending`);
    },
    /** Timers still waiting to run. */
    pending: () => pending.size,
  };
}
