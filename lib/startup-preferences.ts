import type { Preferences } from './types';

interface PreferencesApi {
  loadPreferences: () => Promise<Preferences>;
  onPreferencesChanged?: (callback: (prefs: Preferences) => void) => () => void;
}

/** Read preferences once at startup and share them, instead of one IPC read per consumer. */
export function createStartupPreferences(api: Partial<PreferencesApi> | undefined) {
  let current: Preferences | undefined;
  let changed = false;
  // Every read is a promise: a page with no API or no loadPreferences (a fixture), or a read that throws before it
  // returns, rejects instead of throwing an uncaught error.
  const read = () =>
    new Promise<Preferences>((resolve) => {
      if (!api?.loadPreferences) throw new Error('This page cannot read preferences.');
      resolve(api.loadPreferences());
    });
  // A failed read resolves to undefined: settings recovery must stay available.
  const ready = read().then(
    (prefs) => {
      if (!changed) current = prefs;
      return prefs;
    },
    () => undefined
  );
  api?.onPreferencesChanged?.((prefs) => {
    changed = true;
    current = prefs;
  });
  let taken = false;
  return {
    /** The preferences read at startup. Startup-only settings, such as the diff highlighter, use these. */
    ready,
    /** The latest preferences seen, or undefined until the startup read finishes. */
    current: () => current,
    /** The first caller receives the startup read; later callers read again, so they never see stale values. */
    initial(): Promise<Preferences> {
      if (taken) return read();
      taken = true;
      return ready.then((prefs) => (changed ? current : prefs) ?? read());
    },
  };
}

// Created on first use, so test fixtures can install electronAPI after importing the app.
let shared: ReturnType<typeof createStartupPreferences> | undefined;
const startup = () =>
  (shared ??= createStartupPreferences((window as { electronAPI?: Partial<PreferencesApi> }).electronAPI));

/** Resolves once the startup read finishes, with undefined if it failed. The renderer calls this first. */
export const preferencesReady = (): Promise<Preferences | undefined> => startup().ready;
/** Synchronous; kept current by preferences-changed. */
export const startupPreferences = (): Preferences | undefined => startup().current();
/** The first queue page uses the startup read; later pages and retries read again. */
export const initialPreferences = (): Promise<Preferences> => startup().initial();
