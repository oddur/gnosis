/** How long quitting waits, in total, for background workers and child processes to stop before it ends them. */
export const QUIT_SHUTDOWN_MS = 2_000;

/** One owner of background work: a worker thread pool, a service, or the child processes (lib/child-processes.ts). */
export interface QuitParticipant {
  name: string;
  /**
   * Refuses new work, cancels the work in flight, and asks its workers to exit. Settles once they have exited. It may
   * throw or never settle: quitting goes on without it.
   */
  stop(): unknown;
  /** Ends whatever is still running at the deadline, or after `stop` threw. A worker thread's `stop` already ends it. */
  kill?(): void;
}

export interface QuitTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

const realTimers: QuitTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * Stops every participant in parallel, then ends the ones that haven't stopped by one shared deadline. Never rejects,
 * and never takes longer than `deadlineMs`: a participant that throws is killed at once, and one that hangs is killed
 * at the deadline. Resolves with the names of the participants that stopped by themselves and those that were killed.
 */
export async function stopForQuit(
  participants: readonly QuitParticipant[],
  {
    deadlineMs = QUIT_SHUTDOWN_MS,
    timers = realTimers,
    log = (message: string, error?: unknown) =>
      console.warn(`[quit] ${message}`, ...(error === undefined ? [] : [error])),
  }: { deadlineMs?: number; timers?: QuitTimers; log?: (message: string, error?: unknown) => void } = {}
): Promise<{ stopped: string[]; killed: string[] }> {
  const stopped: string[] = [];
  const killed: string[] = [];
  const pending = new Set(participants);
  const kill = (participant: QuitParticipant) => {
    if (!pending.delete(participant)) return;
    killed.push(participant.name);
    try {
      participant.kill?.();
    } catch (error) {
      log(`Could not end ${participant.name}.`, error);
    }
  };
  const stops = participants.map(async (participant) => {
    try {
      await participant.stop();
      if (pending.delete(participant)) stopped.push(participant.name);
    } catch (error) {
      log(`${participant.name} did not stop cleanly; ending it.`, error);
      kill(participant);
    }
  });
  let timer: unknown;
  // timing-ok: a shutdown deadline, raced against the real exits; it never decides an outcome on its own.
  const deadline = new Promise<void>((resolve) => {
    timer = timers.setTimeout(resolve, deadlineMs);
  });
  await Promise.race([Promise.all(stops), deadline]);
  timers.clearTimeout(timer);
  if (pending.size) log(`Ending what didn't stop in ${deadlineMs} ms: ${[...pending].map((p) => p.name).join(', ')}.`);
  for (const participant of [...pending]) kill(participant);
  return { stopped, killed };
}

/**
 * The preparation a quit runs once: refuse new work, save, then stop background work. A worker is never stopped while
 * a save it holds runs. When `save` resolves false (the save failed and you chose Keep open), nothing is stopped and
 * new work is allowed again.
 */
export function createPrepareQuit({
  refuse,
  allow,
  save,
  stop,
}: {
  /** From now on, new generations, chats and AI runs are refused. */
  refuse: () => void;
  /** Undoes `refuse`, when the app stays open. */
  allow: () => void;
  /** Resolves true when the app may quit. */
  save: () => Promise<boolean>;
  stop: () => Promise<unknown>;
}) {
  return async (): Promise<boolean> => {
    refuse();
    let saved = false;
    try {
      saved = await save();
    } finally {
      if (!saved) allow();
    }
    if (saved) await stop();
    return saved;
  };
}

/**
 * Holds Electron's quit until the app is ready to exit. `before-quit` calls `beforeQuit`: the first quit is held
 * (`preventDefault`) while `prepare` runs once (saves, then the worker shutdown); when it resolves true the gate opens
 * and quits again, and that second `before-quit` passes. A quit asked for while `prepare` runs is held and joins it,
 * so `prepare` never runs twice at once and the app exits once. `prepare` resolving false (you kept the app open)
 * leaves the gate shut, so a later quit prepares again. A `prepare` that throws opens the gate: an app that can't quit
 * is worse than one that quits without its cleanup.
 *
 * A caller that exits another way (an update's `quitAndInstall`, a relaunch) calls `prepare` instead, and then exits
 * itself. It wins over a held quit that joined the same preparation: the gate then doesn't call `quit`.
 */
export function createQuitGate({
  prepare,
  quit,
  log = (message: string, error: unknown) => console.error(`[quit] ${message}`, error),
}: {
  prepare: () => Promise<boolean>;
  quit: () => void;
  log?: (message: string, error: unknown) => void;
}) {
  let open = false;
  let running: Promise<boolean> | undefined;
  /** A caller of `prepare` exits the app itself once preparation succeeds. */
  let handedOff = false;
  const run = () =>
    (running ??= prepare()
      .catch((error: unknown) => {
        log('Preparing to quit failed; quitting anyway.', error);
        return true;
      })
      .then((proceed) => {
        running = undefined;
        if (proceed) open = true;
        else handedOff = false;
        return proceed;
      }));
  return {
    /** Whether the app may exit now. */
    isOpen: () => open,
    /** Whether a preparation is running: new work is refused, and a quit joins it. */
    isPreparing: () => !!running,
    /** For `before-quit`. */
    beforeQuit(event: { preventDefault(): void }) {
      if (open) return;
      event.preventDefault();
      if (running) return;
      void run().then((proceed) => {
        if (proceed && !handedOff) quit();
      });
    },
    /**
     * Prepares without quitting, for a caller that exits another way. Resolves true once the app may exit; the caller
     * then exits, and the gate doesn't.
     */
    prepare(): Promise<boolean> {
      if (open) return Promise.resolve(true);
      handedOff = true;
      return run();
    },
  };
}
