import type { TerminalOutput } from './terminal-sessions';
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
/** Which worktree folder each terminal runs in, for the activity listeners. */
const terminalFolders = new Map<string, string>();
const activityListeners = new Map<string, Set<() => void>>();
let subscribed = false;

function subscribe() {
  if (subscribed) return;
  subscribed = true;
  window.electronAPI.onTerminalOutput((output) => {
    outputListeners.get(output.id)?.forEach((listener) => listener(output));
    const folder = terminalFolders.get(output.id);
    if (folder) activityListeners.get(folder)?.forEach((listener) => listener());
  });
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
/** Any output from a worktree's terminals: Live Changes refresh's signal that something ran. */
export const onWorktreeActivity = (folder: string, listener: () => void) => add(activityListeners, folder, listener);
/** Notes which worktree a terminal runs in, as main listed it. */
export function rememberTerminal(id: string, folder: string) {
  subscribe();
  terminalFolders.set(id, folder);
}
export const forgetTerminal = (id: string) => terminalFolders.delete(id);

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

/** The drawer's height and whether it fills the view: one for every worktree, kept on this computer. */
const LAYOUT_KEY = 'gnosis-terminal-drawer:v1';
export const DRAWER_MIN_HEIGHT = 120;
export const DRAWER_DEFAULT_HEIGHT = 280;
export function readDrawerLayout(): { height: number; expanded: boolean } {
  try {
    const value = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as { height?: unknown; expanded?: unknown };
    return {
      height:
        typeof value.height === 'number' && value.height >= DRAWER_MIN_HEIGHT
          ? Math.round(value.height)
          : DRAWER_DEFAULT_HEIGHT,
      expanded: value.expanded === true,
    };
  } catch {
    return { height: DRAWER_DEFAULT_HEIGHT, expanded: false };
  }
}
export function writeDrawerLayout(layout: { height: number; expanded: boolean }) {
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
