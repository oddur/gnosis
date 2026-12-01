import { useSyncExternalStore } from 'react';
import { markTriage, nextOpen, selectTriage } from './triage';
import { updateTriage } from './triage-store';

/**
 * Triage as the rest of the app sees it, so a PR opened from Triage can show where it is in the list and offer the
 * next step (components/TriageBar.tsx). The Triage page publishes its list here; a PR page asks for the way back or
 * on, and writes the selection to the day on disk (lib/triage-store.ts), which the page reads when it shows again.
 */
export interface SessionBarStep {
  id: string;
  url: string;
  number: number;
  title: string;
  /** Next up's reason for the step: "approved by lena", "updated since your review". */
  why: string;
  /** Not handled yet: where Next goes. */
  open: boolean;
}
export interface SessionBarState {
  account: string;
  steps: readonly SessionBarStep[];
  /** The PR Triage opened last: the bar shows on its page. */
  opened?: string;
  /** PRs finished where they were opened: a review submitted, or every change viewed. */
  finished: ReadonlySet<string>;
}
export type SessionRequest = 'back' | 'next';

let state: SessionBarState | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

/** Triage's list, or null when signed out. What was finished stays while the same PRs are listed. */
export function publishSession(next: Omit<SessionBarState, 'finished' | 'opened'> | null) {
  if (!next) {
    if (state === null) return;
    state = null;
  } else {
    const urls = new Set(next.steps.map((step) => step.url));
    const finished = new Set([...(state?.finished ?? [])].filter((url) => urls.has(url)));
    const opened = state?.account === next.account && state.opened && urls.has(state.opened) ? state.opened : undefined;
    state = { ...next, finished, ...(opened ? { opened } : {}) };
  }
  notify();
}
/** Triage opened this PR: its page shows the Triage bar. */
export function openedFromTriage(url: string) {
  if (!state || state.opened === url) return;
  state = { ...state, opened: url };
  notify();
}
/** A PR of the list was finished where it was opened. Other PRs are not Triage's business. */
export function markSessionFinished(url: string) {
  if (!state || state.finished.has(url) || !state.steps.some((step) => step.url === url)) return;
  state = { ...state, finished: new Set([...state.finished, url]) };
  notify();
}
/**
 * Back or Next from a PR's Triage bar: back to the PR's step, or on to the next open step after it. A PR finished where
 * it was opened (a review, or every change viewed) is marked reviewed. Returns false when the PR is not Triage's.
 */
export function requestSession(request: SessionRequest, url: string, now = Date.now()): boolean {
  const current = state;
  const step = current?.steps.find((each) => each.url === url);
  if (!current || !step) return false;
  const finished = current.finished.has(url);
  const steps = current.steps.map((each) => (each.id === step.id && finished ? { ...each, open: false } : each));
  const to = request === 'next' ? nextOpen(steps, step.id) : step.id;
  updateTriage(current.account, (day) => {
    const marked = finished && !day.marks[step.id]?.act ? markTriage(day, step.id, { outcome: 'done', at: now, act: 'reviewed' }) : day;
    // Nothing open after it: no selection, and Triage shows its done summary.
    return selectTriage(marked, to);
  }, now);
  state = { ...current, steps, opened: undefined };
  notify();
  return true;
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useSessionState = () => useSyncExternalStore(subscribe, () => state);
export const peekSessionState = () => state;
