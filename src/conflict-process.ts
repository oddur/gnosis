import { spawn } from 'node:child_process';
import { childProcesses } from '../lib/child-processes';

/** Why `runConflictProcess` stopped a process that ran past its `timeout`. Callers tell a timeout from a failure by it. */
export const CONFLICT_PROCESS_TIMEOUT = 'The operation timed out. Reopen the workspace to check its saved state.';
/** A process `runConflictProcess` stopped at its time limit, as opposed to one that failed. */
export const isConflictProcessTimeout = (error: unknown) =>
  error instanceof Error && error.message === CONFLICT_PROCESS_TIMEOUT;

/** Stderr a records-mode run keeps. */
const STDERR_KEPT = 64 * 1024;

/** Bounded subprocess groups: cancellation also stops Git's network helpers. */
export function runConflictProcess(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string | Buffer;
    signal?: AbortSignal;
    timeout?: number;
    maxBytes?: number;
    /**
     * Reads stdout as records ending in `separator` and stops the process after `count` of them, resolving with
     * those records and `stopped: true`. Past `maxBytes` it stops too, resolving with `overflow: true` and the first
     * `maxBytes` bytes (the last record may be cut) instead of failing. For listings a caller caps (research's git grep and ls-tree).
     */
    records?: { separator: number; count: number };
  } = {}
): Promise<{ code: number; stdout: Buffer; stderr: string; stopped?: boolean; overflow?: boolean }> {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const grouped = process.platform !== 'win32';
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: 'pipe',
      detached: grouped,
    });
    // Quitting stops its whole group (lib/child-processes.ts).
    childProcesses.trackChild(child, { group: grouped });
    const out: Buffer[] = [],
      err: Buffer[] = [];
    let size = 0,
      failure: Error | undefined,
      early: 'stopped' | 'overflow' | undefined,
      errBytes = 0,
      records = 0,
      forceTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = (reason: Error | 'stopped' | 'overflow') => {
      if (failure || early) return;
      if (reason instanceof Error) failure = reason;
      else early = reason;
      if (grouped && child.pid) {
        const pid = child.pid;
        try {
          process.kill(-pid, 'SIGTERM');
        } catch {
          child.kill();
        }
        forceTimer = setTimeout(() => {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            /* Already exited. */
          }
        }, 1000);
      } else if (child.pid) {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('error', () => child.kill());
      } else child.kill();
    };
    const abort = () => stop(new Error('Operation cancelled. Reopen the workspace to inspect the saved draft.'));
    options.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => stop(new Error(CONFLICT_PROCESS_TIMEOUT)), options.timeout ?? 120_000);
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(forceTimer);
      options.signal?.removeEventListener('abort', abort);
    };
    const collectRecords = (data: Buffer, wanted: { separator: number; count: number }) => {
      if (early) return;
      const limit = options.maxBytes ?? 32 * 1024 * 1024;
      for (let at = data.indexOf(wanted.separator); at >= 0; at = data.indexOf(wanted.separator, at + 1)) {
        if (++records >= wanted.count) {
          // The records wanted must themselves fit.
          if (size + at + 1 > limit) {
            stop('overflow');
            return;
          }
          out.push(data.subarray(0, at + 1));
          stop('stopped');
          return;
        }
      }
      // Past the limit, the bytes up to it are kept: a caller may use the whole records among them.
      if (size + data.length > limit) {
        out.push(data.subarray(0, Math.max(0, limit - size)));
        size = limit;
        stop('overflow');
      } else {
        size += data.length;
        out.push(data);
      }
    };
    const collect = (list: Buffer[], data: Buffer) => {
      if (options.records) {
        // Records mode counts stdout alone; stderr keeps its start and never fails the run.
        if (list === out) collectRecords(data, options.records);
        else if (errBytes < STDERR_KEPT) {
          err.push(data.subarray(0, STDERR_KEPT - errBytes));
          errBytes += data.length;
        }
        return;
      }
      size += data.length;
      if (size > (options.maxBytes ?? 32 * 1024 * 1024))
        stop(new Error('This conflict is too large to resolve in Gnosis.'));
      else list.push(data);
    };
    child.stdout.on('data', (data: Buffer) => collect(out, data));
    child.stderr.on('data', (data: Buffer) => collect(err, data));
    child.stdin.on('error', () => {
      /* A stopped process may close stdin before consuming it. */
    });
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('close', (code) => {
      cleanup();
      if (failure) reject(failure);
      else
        resolve({
          code: early ? 0 : (code ?? 128),
          stdout: Buffer.concat(out),
          stderr: Buffer.concat(err).toString('utf8'),
          ...(early ? { [early]: true } : {}),
        });
    });
    child.stdin.end(options.input);
  });
}
