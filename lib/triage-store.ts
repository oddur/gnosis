import { useSyncExternalStore } from 'react';
import { parseTriage, serializeTriage, triageDayAt, type TriageDay } from './triage';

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

function load(account: string, now: number, store: Store | undefined): TriageDay {
  try {
    return parseTriage(store?.getItem(triageKey(account)), now);
  } catch {
    // Storage that can't be read: the day this window has, else a new one.
    return triageDayAt(days.get(account.toLowerCase()), now);
  }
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
    store?.setItem(triageKey(account), serializeTriage(next));
  } catch {
    /* Kept for this window. */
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
/** For tests: forget what this window read. */
export const resetTriageStore = () => days.clear();
