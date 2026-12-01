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
  const raw = (() => {
    try {
      return store?.getItem(triageKey(account)) ?? null;
    } catch {
      return null;
    }
  })();
  const current = load(account, now, store);
  const next = change(current);
  const shown = days.get(key);
  traceWrite(store, raw, current, next, now);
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
/**
 * Diagnostics for the browser check (tests/triage-browser.ts): with `gnosis-triage-debug` set in storage, each update
 * is recorded on `window.__gnosisTriageTrail`: what was saved, what it read as, and what was written.
 */
function traceWrite(store: Store | undefined, raw: string | null, current: TriageDay, next: TriageDay, now: number) {
  try {
    if (typeof window === 'undefined' || !store?.getItem('gnosis-triage-debug')) return;
    const saved = raw ? (JSON.parse(raw) as { day?: number; marks?: object; order?: unknown[] }) : undefined;
    const trail = ((window as unknown as { __gnosisTriageTrail?: unknown[] }).__gnosisTriageTrail ??= []);
    trail.push({
      now: new Date(now).toISOString(),
      saved: saved ? { day: saved.day ? new Date(saved.day).toISOString() : null, marks: Object.keys(saved.marks ?? {}).length, order: saved.order?.length } : null,
      read: { day: new Date(current.day).toISOString(), marks: Object.keys(current.marks).length, order: current.order.length },
      wrote: { marks: Object.keys(next.marks).length, order: next.order.length, seen: next.seen },
      stack: new Error().stack?.split('\n').slice(2, 6).join(' | '),
    });
  } catch {
    /* Diagnostics only. */
  }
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
