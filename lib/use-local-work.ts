import { useEffect, useState, useSyncExternalStore } from 'react';
import { worktreeKey, type LocalWorkSnapshot } from './local-work';

/** How often a shown Local work section asks for a status pass. */
export const LOCAL_WORK_POLL_MS = 60_000;

const api = () => (typeof window === 'undefined' ? undefined : window.electronAPI);
const available = () => typeof api()?.getLocalWork === 'function';

let shared: LocalWorkSnapshot | undefined;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  const electron = api();
  if (!unsubscribe && electron && available()) {
    const off: unknown = electron.onLocalWorkChanged((snapshot) => {
      shared = snapshot;
      listeners.forEach((fn) => fn());
    });
    unsubscribe = typeof off === 'function' ? (off as () => void) : () => {};
    void electron
      .getLocalWork()
      .then((snapshot) => {
        // Main's last snapshot, unless an event already brought a newer one.
        if (shared?.checkedAt && (snapshot.checkedAt ?? 0) < shared.checkedAt) return;
        shared = snapshot;
        listeners.forEach((fn) => fn());
      })
      .catch(() => {});
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      unsubscribe?.();
      unsubscribe = undefined;
    }
  };
}

/** Asks main for a status pass. Main coalesces passes, so callers need not. */
export function refreshLocalWork(reason: 'open' | 'poll' | 'manual') {
  const electron = api();
  if (!electron || !available()) return Promise.resolve(undefined);
  return electron
    .refreshLocalWork(reason)
    .then((snapshot) => {
      shared = snapshot;
      listeners.forEach((fn) => fn());
      return snapshot;
    })
    .catch(() => undefined);
}

/**
 * The worktrees of the linked clones (main's last pass). While `shown`, it asks for a pass on showing and every
 * 60 s while the window is visible; app focus and the reader's Refresh ask from elsewhere.
 */
export function useLocalWork(shown: boolean): LocalWorkSnapshot | undefined {
  const snapshot = useSyncExternalStore(subscribe, () => shared);
  useEffect(() => {
    if (!shown) return;
    void refreshLocalWork('open');
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshLocalWork('poll');
    }, LOCAL_WORK_POLL_MS);
    return () => clearInterval(timer);
  }, [shown]);
  return snapshot;
}

/** Worktrees the reader hid from the sidebar, on this computer. */
const HIDDEN_KEY = 'gnosis-local-work-hidden:v1';
let hidden: ReadonlySet<string> | undefined;
const hiddenListeners = new Set<() => void>();
/** Every window shares the list: a write starts from what is saved now, and another window's write is picked up. */
function loadHidden(): ReadonlySet<string> {
  try {
    const value = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  } catch {
    return hidden ?? new Set();
  }
}
function readHidden(): ReadonlySet<string> {
  return (hidden ??= loadHidden());
}
function writeHidden(change: (current: Set<string>) => void) {
  const next = new Set(loadHidden());
  change(next);
  hidden = next;
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
  } catch {
    /* Kept for this session. */
  }
  hiddenListeners.forEach((fn) => fn());
}
const onStorage = (event: StorageEvent) => {
  if (event.key !== HIDDEN_KEY && event.key !== null) return;
  hidden = loadHidden();
  hiddenListeners.forEach((fn) => fn());
};
export function setWorktreeHidden(repo: string, path: string, value: boolean) {
  writeHidden((next) => {
    if (value) next.add(worktreeKey(repo, path));
    else next.delete(worktreeKey(repo, path));
  });
}
export function showHiddenWorktrees(repo: string) {
  const prefix = worktreeKey(repo, '');
  writeHidden((next) => {
    for (const key of [...next]) if (key.startsWith(prefix)) next.delete(key);
  });
}
export function subscribeHiddenWorktrees(listener: () => void) {
  if (!hiddenListeners.size) window.addEventListener('storage', onStorage);
  hiddenListeners.add(listener);
  return () => {
    hiddenListeners.delete(listener);
    if (!hiddenListeners.size) window.removeEventListener('storage', onStorage);
  };
}
export const hiddenWorktrees = readHidden;
export function useHiddenWorktrees(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeHiddenWorktrees, readHidden);
}

/** A small local toggle state that survives remounts within the session. */
const opened = new Map<string, boolean>();
export function useSessionToggle(key: string, initial = false): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => opened.get(key) ?? initial);
  return [
    value,
    (next) => {
      opened.set(key, next);
      setValue(next);
    },
  ];
}

/**
 * Repositories whose ignored worktrees the reader chose to show ("N ignored · Show"), on this computer. Shared by every
 * window, like the hidden list.
 */
const SHOW_IGNORED_KEY = 'gnosis-local-work-show-ignored:v1';
let showIgnored: ReadonlySet<string> | undefined;
const showIgnoredListeners = new Set<() => void>();
export function loadShowIgnored(storage: Pick<Storage, 'getItem'> = localStorage): ReadonlySet<string> {
  try {
    const value = JSON.parse(storage.getItem(SHOW_IGNORED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  } catch {
    return new Set();
  }
}
const readShowIgnored = () => (showIgnored ??= loadShowIgnored());
/** Shows or hides one repository's ignored worktrees. Starts from what is saved now, so windows don't undo each other. */
export function setShowIgnored(
  repo: string,
  value: boolean,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage
) {
  const next = new Set(loadShowIgnored(storage));
  if (value) next.add(repo.toLowerCase());
  else next.delete(repo.toLowerCase());
  showIgnored = next;
  try {
    storage.setItem(SHOW_IGNORED_KEY, JSON.stringify([...next]));
  } catch {
    /* Kept for this session. */
  }
  showIgnoredListeners.forEach((fn) => fn());
}
const onShowIgnoredStorage = (event: StorageEvent) => {
  if (event.key !== SHOW_IGNORED_KEY && event.key !== null) return;
  showIgnored = loadShowIgnored();
  showIgnoredListeners.forEach((fn) => fn());
};
function subscribeShowIgnored(listener: () => void) {
  if (!showIgnoredListeners.size) window.addEventListener('storage', onShowIgnoredStorage);
  showIgnoredListeners.add(listener);
  return () => {
    showIgnoredListeners.delete(listener);
    if (!showIgnoredListeners.size) window.removeEventListener('storage', onShowIgnoredStorage);
  };
}
export function useShowIgnored(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeShowIgnored, readShowIgnored);
}
