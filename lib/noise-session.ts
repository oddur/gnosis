import { useSyncExternalStore } from 'react';
import type { NoiseSwitches, SavedNoiseSwitches } from './noise-switches';
import { toggledNoise, type NoiseToggle, type QuietToggles } from './review-diff';

/**
 * A repository's noise switches for this session (lib/noise-switches.ts). `w` shows or hides every quiet change, the
 * switches a repository sets in Settings › Repositories too: those it changes only until Gnosis quits, here, and the
 * saved setting stays as it was. The repository's saved switches are noted as the views read them, so `w`, which runs
 * outside React, knows what the reader sees.
 */
const session = new Map<string, SavedNoiseSwitches>();
const remembered = new Map<string, SavedNoiseSwitches>();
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

/** The switches a repository saved, as last noted. */
export const savedRepositorySwitches = (repo: string) => saved.get(key(repo));
/** What a repository's switches were before the `w` that turned them off, kept per repository. */
export const rememberedRepositorySwitches = (repo: string) => remembered.get(key(repo));
export function rememberRepositorySwitches(repo: string, switches: SavedNoiseSwitches) {
  remembered.set(key(repo), switches);
}

/** Sets a repository's switches for the session; null drops them, so its saved switches apply again. */
export function setSessionSwitches(repo: string, switches: SavedNoiseSwitches | null) {
  if (switches) session.set(key(repo), switches);
  else session.delete(key(repo));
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
let rememberedOwn: NoiseSwitches | undefined;
/**
 * `w`: works out the toggle from the reader's own switches and the repository on screen's, and keeps each part where it
 * belongs: the reader's own to remember here, the repository's per repository and for the session. The caller saves
 * `own` (lib/quiet-changes.ts).
 */
export function toggleNoise(appearance: QuietToggles, repo: string | undefined): NoiseToggle {
  const result = toggledNoise(
    appearance,
    repo ? { saved: saved.get(key(repo)), session: session.get(key(repo)), remembered: remembered.get(key(repo)) } : {},
    rememberedOwn
  );
  if (result.rememberOwn) rememberedOwn = result.rememberOwn;
  if (repo && result.rememberRepository) remembered.set(key(repo), result.rememberRepository);
  if (repo && result.session !== undefined) setSessionSwitches(repo, result.session);
  return result;
}

/** Tests only. */
export function resetSessionSwitches() {
  session.clear();
  saved.clear();
  remembered.clear();
  rememberedOwn = undefined;
  revision++;
}
