import { createOutputRing, type OutputRing } from './terminal-ring';
import type { LocalWorkSnapshot } from './local-work';

/**
 * The worktree terminal's sessions, in main (docs/terminal.md). Main owns every PTY: it checks the folder, picks the
 * shell and the environment, keeps the last 512 KB of output, and sends output only to the window that attached last.
 * The PTYs themselves run in a utility process (src/terminal-host.ts), behind `TerminalHost`.
 */

/** The most a renderer may write in one message: a paste larger than this is refused, not cut. */
export const TERMINAL_WRITE_LIMIT = 64 * 1024;
/** Terminals per worktree. */
export const TERMINALS_PER_WORKTREE = 4;
/** How long output collects before it goes to the window, so a busy shell sends one message a frame. */
export const TERMINAL_BATCH_MS = 16;
/**
 * How long ending every terminal waits for the host to report the shells' exits before it force-kills what is left
 * and settles anyway: a shell that ignores its kill, or an exit report that never comes, never holds Gnosis open.
 */
export const TERMINAL_DISPOSE_MS = 1_500;
export const TERMINAL_COLS = { min: 2, max: 1000 };
export const TERMINAL_ROWS = { min: 1, max: 500 };

export interface TerminalSpawn {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

/** The PTY side: a utility process in the app, a fake in tests. */
export interface TerminalHost {
  spawn(id: string, options: TerminalSpawn): void;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  kill(id: string): void;
}

/** What the host reports back. */
export interface TerminalHostEvents {
  spawned(id: string, pid: number): void;
  data(id: string, data: string): void;
  exit(id: string, code: number | null): void;
}

export interface TerminalInfo {
  id: string;
  /** "Terminal 2": the lowest number free in its worktree when it opened. */
  title: string;
  /** Set once the shell exited; the tab stays until it is closed. */
  exitCode?: number | null;
}

export interface TerminalAttach {
  data: string;
  /** Live output whose `end` is not past this is already in `data`. */
  end: number;
  /**
   * A screen showed this output before: its queries (device attributes, cursor position) were answered then and must
   * not be answered again. False on the first attach, when they still wait for their answer.
   */
  replay: boolean;
  exited: boolean;
  exitCode?: number | null;
}

export interface TerminalOutput {
  id: string;
  data: string;
  end: number;
}

interface Session {
  id: string;
  number: number;
  repo: string;
  folder: string;
  owner: number;
  ring: OutputRing;
  pending: string;
  flush?: unknown;
  pid?: number;
  /** A screen has attached: later attaches replay output it already answered. */
  shown: boolean;
  exited: boolean;
  exitCode?: number | null;
}

export interface TerminalSessionsOptions {
  host: TerminalHost;
  /** `knownWorktree`: the listed folder, canonical, or a throw. */
  worktree(repo: unknown, folder: unknown): string;
  shell(): { file: string; args: string[] };
  env(): Record<string, string>;
  /** Sends to a window by its webContents id; a closed window is skipped. */
  send(owner: number, channel: 'terminal-output', payload: TerminalOutput): void;
  send(owner: number, channel: 'terminal-exit', payload: { id: string; exitCode: number | null }): void;
  /**
   * To every window: that a worktree's terminal printed something (no bytes, once per batch), for each window's Live
   * Changes refresh, and that a shell exited.
   */
  broadcast?(channel: 'terminal-activity', payload: { folder: string }): void;
  broadcast?(channel: 'terminal-exit', payload: { id: string; exitCode: number | null }): void;
  /** A PTY started: main tracks it so quitting stops it (lib/child-processes.ts). `exited` settles when it ends. */
  started?(pid: number, exited: Promise<void>): void;
  /** Force-kills a shell and its children: SIGKILL to its process group, `taskkill /T /F` on Windows. */
  forceKill?(pid: number): void;
  /** Ids for new sessions. */
  newId?: () => string;
  timers?: { set(callback: () => void, ms: number): unknown; clear(timer: unknown): void };
}

const intIn = (value: unknown, { min, max }: { min: number; max: number }, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

export function createTerminalSessions(options: TerminalSessionsOptions) {
  const sessions = new Map<string, Session>();
  /** A tracked shell's exit, settled only when the host reports it or the host itself ends: never on a mere close. */
  const exits = new Map<string, { pid: number; done: Promise<void>; resolve: () => void }>();
  /** Shells closed before they exited: a late `spawned` is still tracked, and killed. */
  const closing = new Set<string>();
  const exited = (id: string) => {
    exits.get(id)?.resolve();
    exits.delete(id);
    closing.delete(id);
  };
  const timers = options.timers ?? {
    set: (callback: () => void, ms: number) => setTimeout(callback, ms),
    clear: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  };
  let counter = 0;
  const newId = options.newId ?? (() => `terminal-${Date.now().toString(36)}-${(++counter).toString(36)}`);

  const owned = (owner: number, id: unknown) => {
    const session = typeof id === 'string' ? sessions.get(id) : undefined;
    return session && session.owner === owner ? session : undefined;
  };
  const flush = (session: Session) => {
    session.flush = undefined;
    if (!session.pending) return;
    const data = session.pending;
    session.pending = '';
    options.send(session.owner, 'terminal-output', { id: session.id, data, end: session.ring.end() });
    options.broadcast?.('terminal-activity', { folder: session.folder });
  };
  const info = (session: Session): TerminalInfo => ({
    id: session.id,
    title: `Terminal ${session.number}`,
    ...(session.exited ? { exitCode: session.exitCode ?? null } : {}),
  });
  const inFolder = (folder: string) => [...sessions.values()].filter((session) => session.folder === folder);

  const events: TerminalHostEvents = {
    spawned(id, pid) {
      const session = sessions.get(id);
      if (!closing.has(id) && (!session || session.exited)) return;
      if (session) session.pid = pid;
      let resolve = () => {};
      const done = new Promise<void>((settle) => (resolve = settle));
      exits.set(id, { pid, done, resolve });
      options.started?.(pid, done);
      // Closed while it started: it is tracked now, and asked to end again.
      if (closing.has(id)) options.host.kill(id);
    },
    data(id, data) {
      const session = sessions.get(id);
      if (!session || typeof data !== 'string' || !data) return;
      session.ring.push(data);
      session.pending += data;
      session.flush ??= timers.set(() => flush(session), TERMINAL_BATCH_MS);
    },
    exit(id, code) {
      const session = sessions.get(id);
      exited(id);
      if (!session || session.exited) return;
      if (session.flush !== undefined) timers.clear(session.flush);
      flush(session);
      session.exited = true;
      session.exitCode = code;
      if (options.broadcast) options.broadcast('terminal-exit', { id, exitCode: code });
      else options.send(session.owner, 'terminal-exit', { id, exitCode: code });
    },
  };

  return {
    events,
    /** Opens a login shell in a listed worktree, for the window that asked. */
    open(owner: number, repo: unknown, folder: unknown, size?: { cols?: unknown; rows?: unknown }): TerminalInfo {
      const cwd = options.worktree(repo, folder);
      const here = inFolder(cwd);
      if (here.length >= TERMINALS_PER_WORKTREE)
        throw new Error(`A worktree can have ${TERMINALS_PER_WORKTREE} terminals. Close one to open another.`);
      let number = 1;
      while (here.some((session) => session.number === number)) number++;
      const session: Session = {
        id: newId(),
        number,
        repo: repo as string,
        folder: cwd,
        owner,
        ring: createOutputRing(),
        pending: '',
        shown: false,
        exited: false,
      };
      sessions.set(session.id, session);
      try {
        options.host.spawn(session.id, {
          ...options.shell(),
          cwd,
          env: options.env(),
          cols: intIn(size?.cols, TERMINAL_COLS, 80),
          rows: intIn(size?.rows, TERMINAL_ROWS, 24),
        });
      } catch (error) {
        sessions.delete(session.id);
        throw error;
      }
      return info(session);
    },
    /** The terminals of a listed worktree, in the order they opened. */
    list(repo: unknown, folder: unknown): TerminalInfo[] {
      const cwd = options.worktree(repo, folder);
      return inFolder(cwd).map(info);
    },
    /**
     * Shows a terminal in a window: its buffered output, then live output. The window becomes its owner, so a window
     * opened again (or a drawer opened again) takes it over. Output collected for the previous owner is in `data`.
     */
    attach(owner: number, repo: unknown, folder: unknown, id: unknown): TerminalAttach {
      const cwd = options.worktree(repo, folder);
      const session = typeof id === 'string' ? sessions.get(id) : undefined;
      if (!session || session.folder !== cwd) throw new Error('This terminal is closed.');
      if (session.flush !== undefined) timers.clear(session.flush);
      session.flush = undefined;
      session.pending = '';
      session.owner = owner;
      const replay = session.shown;
      session.shown = true;
      return {
        ...session.ring.snapshot(),
        replay,
        exited: session.exited,
        ...(session.exited ? { exitCode: session.exitCode ?? null } : {}),
      };
    },
    /** Keystrokes and pastes, from the owning window only, at most 64 KiB at a time. */
    write(owner: number, id: unknown, data: unknown): boolean {
      const session = owned(owner, id);
      if (!session || session.exited || typeof data !== 'string' || !data) return false;
      if (data.length > TERMINAL_WRITE_LIMIT) return false;
      options.host.write(session.id, data);
      return true;
    },
    resize(owner: number, id: unknown, cols: unknown, rows: unknown): boolean {
      const session = owned(owner, id);
      if (!session || session.exited) return false;
      if (typeof cols !== 'number' || typeof rows !== 'number') return false;
      options.host.resize(session.id, intIn(cols, TERMINAL_COLS, 80), intIn(rows, TERMINAL_ROWS, 24));
      return true;
    },
    /**
     * Ends a terminal and forgets it. Any window may close a terminal of a listed worktree, so a tab never disappears
     * while its shell runs on unseen.
     */
    close(repo: unknown, folder: unknown, id: unknown): boolean {
      const cwd = options.worktree(repo, folder);
      const session = typeof id === 'string' ? sessions.get(id) : undefined;
      if (!session || session.folder !== cwd) return false;
      end(session);
      return true;
    },
    /** Shells still running, for the quit question. */
    running: () => [...sessions.values()].filter((session) => !session.exited).length,
    /** Shells still running in a folder. */
    runningIn: (folder: string) => inFolder(folder).filter((session) => !session.exited).length,
    /** Each worktree with terminals, once. */
    places: () => {
      const seen = new Map<string, { repo: string; folder: string }>();
      for (const session of sessions.values()) seen.set(session.folder, { repo: session.repo, folder: session.folder });
      return [...seen.values()];
    },
    /** Ends every terminal in a folder: its worktree was removed. */
    closeFolder(folder: string) {
      for (const session of inFolder(folder)) end(session);
    },
    /** The host process ended: every shell it ran is gone, closed ones too. */
    hostExited() {
      for (const session of sessions.values()) events.exit(session.id, null);
      for (const id of [...exits.keys()]) exited(id);
    },
    /**
     * Ends every terminal. Settles once the host reported each tracked shell's exit (or itself ended), and never later
     * than `deadlineMs`: then what is left is force-killed and counted as gone. Reports what it had to force.
     */
    dispose(deadlineMs = TERMINAL_DISPOSE_MS): Promise<{ forced: number[] }> {
      for (const session of [...sessions.values()]) end(session);
      const all = Promise.all([...exits.values()].map((exit) => exit.done));
      if (!exits.size) return Promise.resolve({ forced: [] });
      return new Promise((resolve) => {
        const deadline = timers.set(() => {
          const forced = [...exits.entries()];
          for (const [id, exit] of forced) {
            options.forceKill?.(exit.pid);
            exited(id);
          }
          resolve({ forced: forced.map(([, exit]) => exit.pid) });
        }, deadlineMs);
        void all.then(() => {
          timers.clear(deadline);
          resolve({ forced: [] });
        });
      });
    },
  };

  function end(session: Session) {
    if (session.flush !== undefined) timers.clear(session.flush);
    sessions.delete(session.id);
    if (session.exited) return;
    // Still tracked until the host says it exited: quitting's SIGKILL at the deadline reaches what ignores the kill.
    closing.add(session.id);
    options.host.kill(session.id);
  }
}
export type TerminalSessions = ReturnType<typeof createTerminalSessions>;

/**
 * The terminals' worktrees that are gone: their repository listed without an error, and the folder not among its
 * worktrees, or listed as prunable. A repository that failed to list, or is no longer linked, proves nothing.
 */
export function removedWorktrees(
  snapshot: LocalWorkSnapshot,
  places: readonly { repo: string; folder: string }[],
  same: (a: string, b: string) => boolean
): string[] {
  return places
    .filter(({ repo, folder }) => {
      const listed = snapshot.repos.find((entry) => entry.repo.toLowerCase() === repo.toLowerCase());
      if (!listed || listed.error) return false;
      const worktree = listed.worktrees.find((entry) => same(entry.path, folder));
      return !worktree || worktree.prunable !== undefined;
    })
    .map(({ folder }) => folder);
}

/** The notification after a removed worktree's running terminals were closed. */
export function removedWorktreeNotice(folder: string, closed: number): string {
  const name = folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
  return `Closed ${closed === 1 ? '1 terminal' : `${closed} terminals`}: worktree ${name} was removed`;
}

/**
 * The question quitting asks first, for what it would stop: reviews generating, and shells running in worktree
 * terminals. None when neither runs.
 */
export function quitStopsQuestion(reviews: number, shells: number): { message: string; detail: string } | undefined {
  if (!reviews && !shells) return undefined;
  const running = [
    reviews ? (reviews === 1 ? 'a review is generating' : `${reviews} reviews are generating`) : '',
    shells ? (shells === 1 ? 'a terminal is running' : `${shells} terminals are running`) : '',
  ].filter(Boolean);
  const detail = [
    reviews ? `${reviews === 1 ? 'The review' : 'The reviews'} will be cancelled.` : '',
    shells
      ? `${shells === 1 ? 'Its shell' : 'Their shells'} and everything running in ${shells === 1 ? 'it' : 'them'} will be stopped.`
      : '',
  ].filter(Boolean);
  return { message: `Quit while ${running.join(' and ')}?`, detail: detail.join(' ') };
}
