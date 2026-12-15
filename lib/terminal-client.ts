import type { TerminalInfo, TerminalOutput } from './terminal-sessions';
import { TERMINAL_WRITE_LIMIT } from './terminal-sessions';

/**
 * The renderer's side of the worktree terminal (docs/terminal.md). Main owns the PTYs and their output; this module
 * routes main's output and exit events to the terminal shown and to each worktree's Live Changes refresh, and keeps the
 * drawer's state for this window's visit, so a tab switch or a closed drawer loses nothing.
 */

type OutputListener = (output: TerminalOutput) => void;
type ExitListener = (exitCode: number | null) => void;

const outputListeners = new Map<string, Set<OutputListener>>();
const exitListeners = new Map<string, Set<ExitListener>>();
const activityListeners = new Map<string, Set<() => void>>();
let subscribed = false;

function subscribe() {
  if (subscribed) return;
  subscribed = true;
  window.electronAPI.onTerminalOutput((output) =>
    outputListeners.get(output.id)?.forEach((listener) => listener(output))
  );
  // Main tells every window, attached or not, when a worktree's terminal printed something.
  window.electronAPI.onTerminalActivity(({ folder }) =>
    activityListeners.get(folder)?.forEach((listener) => listener())
  );
  window.electronAPI.onTerminalExit(({ id, exitCode }) =>
    exitListeners.get(id)?.forEach((listener) => listener(exitCode))
  );
}

const add = <T>(map: Map<string, Set<T>>, key: string, value: T) => {
  subscribe();
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  set.add(value);
  return () => {
    set.delete(value);
    if (!set.size) map.delete(key);
  };
};

/** Live output of one terminal. */
export const onTerminalOutput = (id: string, listener: OutputListener) => add(outputListeners, id, listener);
export const onTerminalExit = (id: string, listener: ExitListener) => add(exitListeners, id, listener);
/** Any output from a worktree's terminals, in any window: Live Changes refresh's signal that something ran. */
export const onWorktreeActivity = (folder: string, listener: () => void) => add(activityListeners, folder, listener);

/**
 * The tab list once `id` closed, from the current list (never a stale copy), and the tab to show next: the same one,
 * or, when the closed tab was shown, its neighbour.
 */
export function withoutTerminal(
  list: readonly TerminalInfo[] | undefined,
  id: string,
  active: string | undefined
): { rest: TerminalInfo[]; next: string | undefined } {
  const all = list ?? [];
  const index = all.findIndex((terminal) => terminal.id === id);
  const rest = all.filter((terminal) => terminal.id !== id);
  if (active !== id) return { rest, next: active };
  return { rest, next: rest[Math.min(Math.max(index, 0), rest.length - 1)]?.id };
}

/**
 * Sends a terminal's size to main when it changes. Main refuses a resize before the window owns the terminal, so
 * nothing is sent, or remembered as sent, until `attached()`; then the current size goes at once.
 */
export function createSizeSender(send: (cols: number, rows: number) => void) {
  let attached = false;
  let last = '';
  const sender = {
    update(size: { cols: number; rows: number } | undefined) {
      if (!attached || !size) return;
      const key = `${size.cols}x${size.rows}`;
      if (key === last) return;
      last = key;
      send(size.cols, size.rows);
    },
    attached(size: { cols: number; rows: number } | undefined) {
      attached = true;
      sender.update(size);
    },
  };
  return sender;
}

/**
 * Sends keystrokes or a paste. Main refuses a write over 64 KiB, so a larger paste goes in pieces, split between
 * characters, never inside a surrogate pair.
 */
export function writeTerminal(id: string, data: string, send = window.electronAPI.writeTerminal) {
  for (let start = 0; start < data.length; ) {
    let end = Math.min(data.length, start + TERMINAL_WRITE_LIMIT);
    if (end < data.length && /[\ud800-\udbff]/.test(data[end - 1])) end--;
    send(id, data.slice(start, end));
    start = end;
  }
}

/** The drawer's place in this window: open or not, and the terminal shown, per worktree. */
const drawers = new Map<string, { open: boolean; active?: string }>();
export const drawerState = (folder: string) => drawers.get(folder) ?? { open: false };
export const setDrawerState = (folder: string, next: { open: boolean; active?: string }) => drawers.set(folder, next);

/** Drawer preferences are shared across worktrees. A narrow window temporarily uses the bottom dock. */
const LAYOUT_KEY = 'gnosis-terminal-drawer:v1';
export const DRAWER_MIN_HEIGHT = 120;
export const DRAWER_MIN_WIDTH = 320;
export const DRAWER_DEFAULT_HEIGHT = 210;
export function drawerLayout(saved?: unknown) {
  const value = saved && typeof saved === 'object' ? saved as Record<string, unknown> : {};
  const size = (n: unknown, min: number, fallback: number) =>
    typeof n === 'number' && Number.isFinite(n) && n >= min ? Math.round(n) : fallback;
  return {
    height: size(value.height, DRAWER_MIN_HEIGHT, DRAWER_DEFAULT_HEIGHT),
    width: size(value.width, DRAWER_MIN_WIDTH, 400),
    right: value.right === true,
    expanded: value.expanded === true,
  };
}
export function readDrawerLayout() {
  try {
    return drawerLayout(JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}'));
  } catch {
    return drawerLayout();
  }
}
export function writeDrawerLayout(layout: ReturnType<typeof drawerLayout>) {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    /* Kept for this visit. */
  }
}

/** ⌃` (Control and the backquote key), on every platform, as VS Code's terminal toggle. */
export const isTerminalToggle = (
  event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'code' | 'key'>
) =>
  event.ctrlKey &&
  !event.metaKey &&
  !event.altKey &&
  !event.shiftKey &&
  (event.code === 'Backquote' || event.key === '`');
