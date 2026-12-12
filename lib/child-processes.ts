import { execFile } from 'node:child_process';

/** A process Gnosis started, as quitting stops it. */
export interface TrackedProcess {
  /** Asks the process to exit: SIGTERM, to its group when it leads one; `taskkill /T` on Windows. */
  terminate(): void;
  /** Ends it at the quit deadline: SIGKILL, or `taskkill /T /F` on Windows. */
  kill(): void;
}

/** What `trackChildProcess` needs of a `ChildProcess`. */
export interface ChildLike {
  readonly pid?: number;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'exit' | 'error', listener: () => void): unknown;
}

export interface ChildProcessRegistryOptions {
  platform?: NodeJS.Platform;
  /** `process.kill`, for a process group. */
  signal?: (pid: number, signal: NodeJS.Signals) => void;
  /**
   * `taskkill /PID <pid> /T`, with `/F` when `force`: npm installs CLIs as .cmd shims, and the real process runs behind
   * the shim, so only a tree stop reaches it. `done(true)` when taskkill confirmed it; "not found" is not an error to
   * report.
   */
  killTree?: (pid: number, force: boolean, done: (confirmed: boolean) => void) => void;
}

/**
 * Every child process the main process starts and hasn't seen exit: AI CLI runs, Git, Mergiraf and the type check.
 * Without this, quitting left them running on their own: the operating system doesn't stop a child when its parent
 * exits, so a Claude run went on for minutes and a `git fetch` kept its locks. Quitting stops them all
 * (src/quit-shutdown.ts): `stop` asks each to exit and settles when every one has; `kill` ends what's left at the
 * deadline. Once quitting starts, a process started late is asked to exit at once.
 */
export function createChildProcessRegistry({
  platform = process.platform,
  signal = (pid, name) => process.kill(pid, name),
  killTree = (pid, force, done) => {
    execFile('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { windowsHide: true }, (error) =>
      done(!error)
    );
  },
}: ChildProcessRegistryOptions = {}) {
  const live = new Map<TrackedProcess, Promise<void>>();
  let closing = false;
  const quietly = (action: () => void) => {
    try {
      action();
    } catch {
      // Exited between the check and the signal.
    }
  };
  const registry = {
    /** Tracks a process until `exited` settles. */
    track(process: TrackedProcess, exited: Promise<void>) {
      live.set(process, exited);
      void exited.finally(() => live.delete(process));
      if (closing) quietly(() => process.terminate());
    },
    /**
     * Tracks a child process until it exits. `group`: it was spawned `detached` on POSIX and leads its own process
     * group, so Git's network helpers stop with it. `tree`: on Windows it was started through a .cmd shim or a shell,
     * and the real process runs behind it.
     *
     * On Windows quitting stops the tree: `taskkill /T` first, `taskkill /T /F` at the deadline. A shim can exit while
     * the process behind it runs on, so a `tree` entry whose `taskkill /T` wasn't confirmed stays tracked after the shim
     * exits, and still gets the forced tree kill at the deadline.
     */
    trackChild(child: ChildLike, { group = false, tree = false }: { group?: boolean; tree?: boolean } = {}) {
      // Already gone, or never started (a missing binary): there is nothing to stop.
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      const pid = child.pid;
      const windows = platform === 'win32';
      let asked = false;
      let confirmed = false;
      let gone = false;
      let release = () => {};
      const exited = new Promise<void>((resolve) => {
        release = resolve;
        const exit = () => {
          gone = true;
          if (!(windows && tree && asked && !confirmed)) resolve();
        };
        child.once('exit', exit);
        child.once('error', () => {
          if (child.exitCode !== null || child.signalCode !== null) exit();
        });
      });
      const send = (name: NodeJS.Signals) => {
        if (group && !windows) {
          try {
            signal(-pid, name);
            return;
          } catch {
            // The group is gone; the child itself may not be.
          }
        }
        child.kill(name);
      };
      registry.track(
        windows
          ? {
              terminate: () => {
                asked = true;
                killTree(pid, false, (ok) => {
                  confirmed = ok;
                  if (ok && gone) release();
                });
              },
              kill: () => {
                // Released at once: the forced kill is the last thing quitting does, and its result changes nothing.
                killTree(pid, true, () => {});
                release();
              },
            }
          : { terminate: () => send('SIGTERM'), kill: () => send('SIGKILL') },
        exited
      );
    },
    size: () => live.size,
    /** Refuses new processes, asks every tracked one to exit, and settles once they all have, late ones too. */
    async stop() {
      closing = true;
      for (const process of live.keys()) quietly(() => process.terminate());
      while (live.size) await Promise.all(live.values());
    },
    /** Force-ends every process still running. */
    kill() {
      for (const process of live.keys()) quietly(() => process.kill());
    },
  };
  return registry;
}

/** The main process's child processes. */
export const childProcesses = createChildProcessRegistry();
