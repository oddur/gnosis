/** What `settled()` says while a rested row waits for its delay. */
export const ROW_INTENT_WAITING = 'a row intent is waiting to fire';

/**
 * Fires once the pointer or keyboard focus rests on a row. Moving on restarts the delay, so a quick
 * pass over the queue or a held arrow key sends nothing until the selection rests. While the list scrolls, rows
 * pass under a still pointer: `scrolled` ignores them until the list has been still for `settleMs`.
 */
export function createRowIntent({
  delayMs = 150,
  settleMs = 250,
  now = () => performance.now(),
  schedule = (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  fire,
  clear,
}: {
  delayMs?: number;
  settleMs?: number;
  now?: () => number;
  /** Runs `run` after `ms`; returns what cancels it. Tests pass their own clock. */
  schedule?: (run: () => void, ms: number) => () => void;
  fire: (id: string) => void;
  clear: () => void;
}) {
  let timer: (() => void) | undefined;
  let fired: string | null = null;
  let scrolledAt = -Infinity;
  const cancel = () => {
    timer?.();
    timer = undefined;
  };
  return {
    enter(id: string) {
      cancel();
      if (id === fired || now() - scrolledAt < settleMs) return;
      timer = schedule(() => {
        timer = undefined;
        fired = id;
        fire(id);
      }, delayMs);
    },
    /** The list scrolled: a row waiting to fire is dropped, and rows entered while it settles are ignored. */
    scrolled() {
      scrolledAt = now();
      cancel();
    },
    leave() {
      cancel();
      if (fired === null) return;
      fired = null;
      clear();
    },
    /**
     * True when no intent is waiting to fire and a row entered now would count; otherwise why not. The browser checks
     * wait on it (lib/test-settled.ts).
     */
    settled(): true | string {
      if (timer) return ROW_INTENT_WAITING;
      const since = now() - scrolledAt;
      return since >= settleMs
        ? true
        : `the list scrolled ${Math.round(since)} ms ago; rows count after ${settleMs} ms`;
    },
    /** A rest is being timed: the row fires unless the pointer or focus moves on first. */
    pending: () => timer !== undefined,
  };
}
export type RowIntent = ReturnType<typeof createRowIntent>;
