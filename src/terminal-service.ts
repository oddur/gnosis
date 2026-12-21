import { execFile } from 'node:child_process';
import { utilityProcess, webContents, type IpcMain } from 'electron';
import type { createChildProcessRegistry } from '../lib/child-processes';
import {
  createTerminalSessions,
  type TerminalHost,
  type TerminalSessions,
  type TerminalSessionsOptions,
  type TerminalSpawn,
} from '../lib/terminal-sessions';
import type { HostEvent, HostRequest } from './terminal-host';

type Registry = ReturnType<typeof createChildProcessRegistry>;

/**
 * Force-kills a shell and everything it started: SIGKILL to its process group (node-pty starts each shell as a
 * session leader), or `taskkill /PID <pid> /T /F` on Windows.
 */
export function forceKillPty(pid: number, platform = process.platform) {
  if (platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  signalPty(pid, 'SIGKILL');
}
function signalPty(pid: number, name: NodeJS.Signals) {
  try {
    process.kill(-pid, name);
  } catch {
    try {
      process.kill(pid, name);
    } catch {
      // Already gone.
    }
  }
}

/**
 * Quitting stops a PTY's shell and its children. On macOS and Linux: SIGHUP to the process group first, the signal a
 * terminal closing sends, which an interactive shell does not ignore as it does SIGTERM; SIGKILL at the deadline. On
 * Windows a console program under ConPTY has no window to close, so a plain `taskkill /T` cannot end it: the tree is
 * force-killed at once.
 */
export function trackPty(registry: Registry, pid: number, exited: Promise<void>, platform = process.platform) {
  const force = () => forceKillPty(pid, platform);
  registry.track({ terminate: platform === 'win32' ? force : () => signalPty(pid, 'SIGHUP'), kill: force }, exited);
}

/**
 * The utility process that runs node-pty (src/terminal-host.ts), started with the first terminal. When it exits, every
 * terminal it ran is reported ended, and the next terminal starts a new one.
 */
export function createTerminalHostProcess({
  script,
  ptyModule,
  registry,
  events,
  hostExited,
}: {
  script: string;
  /** Tests only: the node-pty folder, for a host bundled outside the project. */
  ptyModule?: string;
  registry: Registry;
  events: TerminalSessions['events'];
  hostExited: () => void;
}): TerminalHost & { stop(): void; forceStop(): void } {
  let child: Electron.UtilityProcess | undefined;
  const live = new Set<string>();
  /** Asked to stop: it ends once its shells have exited, so their kill messages are handled first. */
  let stopping = false;
  const stopWhenIdle = () => {
    stopping = true;
    if (!live.size) child?.kill();
  };
  const start = () => {
    if (child) return child;
    const started = utilityProcess.fork(script, [], { serviceName: 'Gnosis terminal', stdio: 'inherit' });
    child = started;
    stopping = false;
    if (ptyModule) started.postMessage({ type: 'init', ptyModule } satisfies HostRequest);
    registry.track(
      {
        // Quitting signals the shells themselves (trackPty); the host goes once they have exited, or at the deadline.
        terminate: stopWhenIdle,
        kill: () => {
          if (started.pid !== undefined) process.kill(started.pid, 'SIGKILL');
        },
      },
      new Promise<void>((resolve) => started.once('exit', () => resolve()))
    );
    started.on('message', (event: HostEvent) => {
      if (event.type === 'spawned') events.spawned(event.id, event.pid);
      else if (event.type === 'data') events.data(event.id, event.data);
      else if (event.type === 'exit') {
        live.delete(event.id);
        events.exit(event.id, event.exitCode);
        if (stopping && !live.size) started.kill();
      } else console.warn(`[terminal] Could not start a shell: ${event.message}`);
    });
    started.once('exit', (code) => {
      if (child === started) child = undefined;
      if (live.size) console.warn(`[terminal] The terminal host exited (${code}) with ${live.size} shells running.`);
      live.clear();
      hostExited();
    });
    return started;
  };
  const post = (request: HostRequest) => child?.postMessage(request);
  return {
    spawn(id: string, options: TerminalSpawn) {
      live.add(id);
      start().postMessage({ type: 'spawn', id, ...options } satisfies HostRequest);
    },
    write: (id, data) => post({ type: 'write', id, data }),
    resize: (id, cols, rows) => post({ type: 'resize', id, cols, rows }),
    kill: (id) => post({ type: 'kill', id }),
    stop: stopWhenIdle,
    /** Ends the host now, shells or not: after `dispose`'s deadline. */
    forceStop: () => child?.kill(),
  };
}

/** The terminal sessions and their IPC (docs/terminal.md). Everything but the worktree check and the shell is here. */
export function createTerminalService({
  script,
  ptyModule,
  registry,
  worktree,
  shell,
  env,
  refuse,
}: {
  script: string;
  ptyModule?: string;
  registry: Registry;
  worktree: TerminalSessionsOptions['worktree'];
  shell: TerminalSessionsOptions['shell'];
  env: TerminalSessionsOptions['env'];
  /** Throws while the app quits: no new terminal starts then. */
  refuse?: () => void;
}) {
  const hosts: { current?: ReturnType<typeof createTerminalHostProcess> } = {};
  const sessions: TerminalSessions = createTerminalSessions({
    host: {
      spawn: (id, options) => hosts.current?.spawn(id, options),
      write: (id, data) => hosts.current?.write(id, data),
      resize: (id, cols, rows) => hosts.current?.resize(id, cols, rows),
      kill: (id) => hosts.current?.kill(id),
    },
    worktree,
    shell,
    env,
    send: (owner: number, channel: string, payload: unknown) => {
      const target = webContents.fromId(owner);
      if (target && !target.isDestroyed()) target.send(channel, payload);
    },
    // Every window hears that a worktree's terminal is busy (never its output) and that a shell exited: a reopened
    // window, or a worktree in a background tab, refreshes its Changes without attaching.
    broadcast: (channel: string, payload: unknown) => {
      for (const target of webContents.getAllWebContents())
        if (!target.isDestroyed() && target.getType() === 'window') target.send(channel, payload);
    },
    started: (pid, exited) => trackPty(registry, pid, exited),
    forceKill: (pid) => forceKillPty(pid),
  });
  const host = createTerminalHostProcess({
    script,
    ptyModule,
    registry,
    events: sessions.events,
    hostExited: () => sessions.hostExited(),
  });
  // The sessions and their host each need the other: the host is reached through this once both exist.
  hosts.current = host;
  return {
    sessions,
    register(ipcMain: IpcMain) {
      ipcMain.handle('terminal-open', (event, repo: unknown, folder: unknown, size: unknown) => {
        refuse?.();
        return sessions.open(event.sender.id, repo, folder, size && typeof size === 'object' ? size : undefined);
      });
      ipcMain.handle('terminal-list', (_event, repo: unknown, folder: unknown) => sessions.list(repo, folder));
      ipcMain.handle('terminal-attach', (event, repo: unknown, folder: unknown, id: unknown) =>
        sessions.attach(event.sender.id, repo, folder, id)
      );
      ipcMain.on(
        'terminal-write',
        (event, id: unknown, data: unknown) => void sessions.write(event.sender.id, id, data)
      );
      ipcMain.on(
        'terminal-resize',
        (event, id: unknown, cols: unknown, rows: unknown) => void sessions.resize(event.sender.id, id, cols, rows)
      );
      ipcMain.handle('terminal-close', (_event, repo: unknown, folder: unknown, id: unknown) =>
        sessions.close(repo, folder, id)
      );
    },
    /** Ends every shell, then the host once they have exited. Quitting's deadline ends whatever is left. */
    dispose() {
      const shells = sessions.dispose();
      host.stop();
      // Settles by the deadline at the latest: then the shells left are force-killed, and the host goes with them.
      return shells.then((result) => {
        if (result.forced.length) {
          console.warn(`[terminal] Force-killed shells that did not exit in time: ${result.forced.join(', ')}.`);
          host.forceStop();
        }
        return result;
      });
    },
  };
}
