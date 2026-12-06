import { execFile } from 'node:child_process';

/** A process Gnosis started, as quitting stops it. */
export interface TrackedProcess {
  /** Asks the process to exit: SIGTERM, to its group when it leads one. */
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
  /** Ends a Windows process tree: npm installs CLIs as .cmd shims, and the real process runs behind the shim. */
  killTree?: (pid: number) => void;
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
  killTree = (pid) => {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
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
     * group, so Git's network helpers stop with it.
     */
    trackChild(child: ChildLike, { group = false }: { group?: boolean } = {}) {
      // Already gone, or never started (a missing binary): there is nothing to stop.
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      const pid = child.pid;
      const exited = new Promise<void>((resolve) => {
        child.once('exit', resolve);
        child.once('error', () => {
          if (child.exitCode !== null || child.signalCode !== null) resolve();
        });
      });
      const send = (name: NodeJS.Signals) => {
        if (group && platform !== 'win32') {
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
        {
          // Windows: a plain kill first, so Git isn't cut off mid-write by the tree kill; the whole tree at the deadline.
          terminate: () => (platform === 'win32' ? child.kill() : send('SIGTERM')),
          kill: () => (platform === 'win32' ? killTree(pid) : send('SIGKILL')),
        },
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
