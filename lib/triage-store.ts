import { useSyncExternalStore } from 'react';
import { overlayDay, parseTriage, serializeTriage, triageDayAt, type TriageDay } from './triage';

/**
 * Triage's day on disk (lib/triage.ts), one per account, shared by every window like the Local work folds
 * (lib/use-local-work.ts): a write starts from what is saved now, so windows don't undo each other, and another
 * window's write is picked up through the storage event. localStorage keeps it across restarts; the day itself says
 * when it ends.
 */
const PREFIX = 'gnosis-triage:v1:';
export const triageKey = (account: string) => `${PREFIX}${account.toLowerCase()}`;

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const local = (): Store | undefined => {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
};
const days = new Map<string, TriageDay>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

/**
 * Days this window could not save (storage full, or not available), apart from the read cache: another window's write
 * clears the cache, never these. Each load lays the unsaved day over what is on disk (`overlayDay`).
 */
const unsaved = new Map<string, TriageDay>();
function load(account: string, now: number, store: Store | undefined): TriageDay {
  const key = account.toLowerCase();
  const cached = days.get(key);
  let disk: TriageDay;
  try {
    const text = store?.getItem(triageKey(account));
    // Nothing saved: start from what this window has, so its changes are not lost.
    disk = cached && (text === null || text === undefined) ? triageDayAt(cached, now) : parseTriage(text, now);
  } catch {
    // Storage that can't be read: the day this window has, else a new one.
    disk = triageDayAt(cached, now);
  }
  const mine = unsaved.get(key);
  return mine ? triageDayAt(overlayDay(disk, mine), now) : disk;
}
/** The account's day as this window has it, read from disk once. It may have ended: see `triageDayAt`. */
export function readTriage(account: string, now = Date.now(), store: Store | undefined = local()): TriageDay {
  const key = account.toLowerCase();
  let day = days.get(key);
  if (!day) {
    day = load(account, now, store);
    days.set(key, day);
  }
  return day;
}
/**
 * Changes the account's day: from what is saved now, at `now`, so a day that ended starts again. Nothing is written
 * when the change keeps the day as it is.
 */
export function updateTriage(account: string, change: (day: TriageDay) => TriageDay, now = Date.now(), store: Store | undefined = local()): TriageDay {
  const key = account.toLowerCase();
  const current = load(account, now, store);
  const next = change(current);
  const shown = days.get(key);
  if (next === current && shown && serializeTriage(shown) === serializeTriage(current)) return shown;
  days.set(key, next);
  try {
    if (!store) throw new Error('No storage');
    store.setItem(triageKey(account), serializeTriage(next));
    unsaved.delete(key);
  } catch {
    // Kept for this window: each later load lays it over the disk until a write gets through.
    unsaved.set(key, next);
  }
  notify();
  return next;
}
const onStorage = (event: StorageEvent) => {
  if (event.key !== null && !event.key.startsWith(PREFIX)) return;
  // Read again on next use: another window wrote it.
  if (event.key === null) days.clear();
  else days.delete(event.key.slice(PREFIX.length));
  notify();
};
export function subscribeTriage(listener: () => void) {
  if (!listeners.size && typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}
/** The account's day, as saved; undefined when signed out. Callers read it at their `now` with `triageDayAt`. */
export function useTriageDay(account: string | null | undefined): TriageDay | undefined {
  return useSyncExternalStore(subscribeTriage, () => (account ? readTriage(account) : undefined));
}
/**
 * The badge's open count per account as this window's page last computed it from its steps, with the day it is for
 * (lib/triage.ts, `liveOpenCount`). The page computes it as it renders, on screen or not, so the badge does not wait
 * for Triage or the Overview to be shown; it is published after the render.
 */
const counts = new Map<string, { day: number; open: number }>();
/** The latest count each account's page rendered, committed after the render: the last render wins. */
const pending = new Map<string, { day: number; open: number }>();
export function publishTriageCount(account: string, day: number, open: number) {
  const key = account.toLowerCase();
  const waiting = pending.has(key);
  pending.set(key, { day, open });
  if (waiting) return;
  queueMicrotask(() => {
    const latest = pending.get(key);
    pending.delete(key);
    const known = counts.get(key);
    if (!latest || (known?.day === latest.day && known.open === latest.open)) return;
    counts.set(key, latest);
    notify();
  });
}
export const triageCount = (account: string) => counts.get(account.toLowerCase());
export function useTriageCount(account: string | null | undefined): { day: number; open: number } | undefined {
  return useSyncExternalStore(subscribeTriage, () => (account ? triageCount(account) : undefined));
}
/** For tests: forget what this window read. */
export const resetTriageStore = () => {
  days.clear();
  counts.clear();
  pending.clear();
  unsaved.clear();
};
