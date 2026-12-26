import { useSyncExternalStore } from 'react';
import type { SavedNoiseSwitches } from './noise-switches';

/**
 * A repository's noise switches for this session (lib/noise-switches.ts). `w` shows or hides every quiet change, the
 * switches a repository sets in Settings › Repositories too: those it changes only until Gnosis quits, here, and the
 * saved setting stays as it was. The repository's saved switches are noted as the views read them, so `w`, which runs
 * outside React, knows what the reader sees.
 */
const session = new Map<string, SavedNoiseSwitches>();
const saved = new Map<string, SavedNoiseSwitches | undefined>();
const listeners = new Set<() => void>();
let revision = 0;
const key = (repo: string) => repo.trim().toLowerCase();

/** The switches a repository saved, as a view read them (lib/use-semantic-noise.ts `useNoiseFilter`). */
export function noteRepositorySwitches(repo: string, switches: SavedNoiseSwitches | undefined) {
  saved.set(key(repo), switches);
}
/** The switches `w` set for a repository this session, or undefined. */
export const sessionSwitches = (repo: string) => session.get(key(repo));
/** A repository's switches as the reader sees them: this session's, else its saved ones. */
export const repositorySwitchesNow = (repo: string) => session.get(key(repo)) ?? saved.get(key(repo));

export function setSessionSwitches(repo: string, switches: SavedNoiseSwitches) {
  session.set(key(repo), switches);
  revision++;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
/** This session's switches for a repository, live. */
export function useSessionSwitches(repo: string | undefined): SavedNoiseSwitches | undefined {
  useSyncExternalStore(subscribe, () => revision);
  return repo ? session.get(key(repo)) : undefined;
}
/** Tests only. */
export function resetSessionSwitches() {
  session.clear();
  saved.clear();
  revision++;
}
