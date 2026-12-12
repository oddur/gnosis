import { useEffect, useRef } from 'react';
import type { Virtualizer, VirtualItem } from '@tanstack/react-virtual';

/**
 * A settled signal for the browser checks: they wait until the app says a part of the screen is done moving, then
 * read it, instead of reading after a fixed sleep or a few frames. Parts register a check under a key, and
 * `window.__gnosisSettled.settled(key)` is true when every check under it passes, and else says why the first one does
not. The check runs when the test asks, so a scroll the test just made counts even if the app has not heard of it yet.
 *
 * Only the test fixtures install the registry (tests/fixtures/workbench.tsx). Without it, registering does nothing.
 */
/** True when settled; otherwise why not, for the test's timeout message. */
export type SettledCheck = () => true | string;
export interface SettledRegistry {
  checks: Map<string, Set<SettledCheck>>;
  settled(key: string): true | string;
  /** For timeout dumps: each key's last answer, when it took it (performance.now()), and how often the answer changed. */
  states?: Map<string, SettledState>;
  /** For timeout dumps: the diff scrollers' recent scroll positions and the layout corrections the app made, newest last. */
  log?: LayoutNote[];
}

/** A key's answer as the checks last read it. `recent` holds its last few answers, newest last. */
export interface SettledState {
  value: true | string;
  since: number;
  changes: number;
  recent: { value: true | string; at: number }[];
}

/** A scroll of a diff scroller (once a frame at most), or a correction the app made to keep the reader's place. */
export interface LayoutNote {
  at: number;
  kind: string;
  where: string;
  scrollTop: number;
  shift?: number;
  detail?: string;
}

const LOG_SIZE = 40;
/** The scrollers whose scroll positions the log keeps. */
const LOGGED_SCROLLERS = '.commit-diff-stream, .explanation-document, [data-diff-scroller]';

function scrollerName(element: Element) {
  return `${element.localName}${element.classList.length ? '.' + [...element.classList].slice(0, 2).join('.') : ''}`;
}

/** Notes a layout event for the timeout dumps. Does nothing without the registry (outside the test fixtures). */
export function noteLayout(note: Omit<LayoutNote, 'at'>) {
  const log = typeof window === 'undefined' ? undefined : window.__gnosisSettled?.log;
  if (!log) return;
  log.push({ at: Math.round(performance.now()), ...note });
  if (log.length > LOG_SIZE) log.splice(0, log.length - LOG_SIZE);
}

function recordState(states: Map<string, SettledState>, key: string, value: true | string) {
  const now = Math.round(performance.now());
  const state = states.get(key);
  if (!state) {
    states.set(key, { value, since: now, changes: 0, recent: [{ value, at: now }] });
    return;
  }
  if (state.value === value) return;
  state.value = value;
  state.since = now;
  state.changes++;
  state.recent.push({ value, at: now });
  if (state.recent.length > 6) state.recent.shift();
}

declare global {
  interface Window {
    __gnosisSettled?: SettledRegistry;
  }
}

export function installSettledRegistry() {
  if (window.__gnosisSettled) return;
  window.__gnosisSettled = {
    checks: new Map(),
    // No check under the key means nothing has mounted yet: not settled.
    settled(key) {
      const checks = this.checks.get(key);
      if (!checks?.size) return `nothing registered under '${key}'`;
      let result: true | string = true;
      for (const check of checks) {
        result = check();
        if (result !== true) break;
      }
      if (this.states) recordState(this.states, key, result);
      return result;
    },
    states: new Map(),
    log: [],
  };
  // The diff scrollers' scroll positions, for the timeout dumps. Scroll events come at most once a frame.
  document.addEventListener(
    'scroll',
    (event) => {
      const target = event.target;
      if (target instanceof Element && target.matches(LOGGED_SCROLLERS))
        noteLayout({ kind: 'scroll', where: scrollerName(target), scrollTop: Math.round(target.scrollTop) });
    },
    { capture: true, passive: true }
  );
}

/** Adds a check under `key` while a part is mounted. Returns the function that removes it. */
export function registerSettled(key: string, check: SettledCheck): () => void {
  const registry = typeof window === 'undefined' ? undefined : window.__gnosisSettled;
  if (!registry) return () => {};
  let checks = registry.checks.get(key);
  if (!checks) registry.checks.set(key, (checks = new Set()));
  checks.add(check);
  return () => checks.delete(check);
}

/**
 * A virtualized list is settled when it has stopped scrolling, has heard the last scroll, and every row on screen is
 * drawn at its measured height: no row still sits at its estimate, and no measurement waits for a render.
 */
export function useVirtualizerSettled<S extends Element>(key: string, virtual: Virtualizer<S, Element>, active = true) {
  const latest = useRef(virtual);
  latest.current = virtual;
  // The rows this render draws. getVirtualItems is memoized: a new array means a change the screen does not show yet.
  const drawn = useRef<VirtualItem[]>([]);
  drawn.current = virtual.getVirtualItems();
  useEffect(() => {
    if (!active || typeof window === 'undefined' || !window.__gnosisSettled) return;
    return registerSettled(key, () => {
      const v = latest.current;
      const scroller = v.scrollElement;
      // A list in a hidden tab is not on the screen the test reads.
      if (!scroller?.isConnected || !scroller.checkVisibility()) return true;
      if (v.isScrolling) return 'still scrolling';
      // The virtualizer can hold a fractional offset (4683.34) where the scroller reports a whole pixel (4683) on macOS;
      // only a difference of a pixel or more is a scroll it has not heard yet.
      if (v.scrollOffset == null || Math.abs(v.scrollOffset - scroller.scrollTop) >= 1)
        return `offset ${v.scrollOffset} has not caught up with scrollTop ${scroller.scrollTop}`;
      const items = v.getVirtualItems();
      if (items !== drawn.current) return 'the rows on screen are not drawn yet';
      for (const item of items) {
        const element = v.elementsCache.get(item.key);
        if (!element?.isConnected) return `row ${item.index} is not mounted`;
        // Sizes are whole pixels (measureElement rounds them).
        const height = element.getBoundingClientRect().height;
        if (Math.abs(height - item.size) >= 1) return `row ${item.index} is ${height}px tall, measured at ${item.size}px`;
      }
      return true;
    });
  }, [key, active]);
}
