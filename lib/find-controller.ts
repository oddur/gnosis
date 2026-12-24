import { findCountLabel, type FindBarState, type FindCommand, type FindPageApi, type FindQuery, type FindResult } from './find-in-page';

/**
 * Find on this screen, in the page (lib/find-in-page.ts): the query in effect, the parts of the screen that take part,
 * and the controller that turns the bar's commands into Chromium searches and the results into the bar's count.
 */

/** A part of the screen the find cannot fully search by itself: the Changes stream, a long list, the terminal. */
export interface FindSource {
  /** Its text for the query in effect is in the DOM. The search waits for it, up to FIND_READY_LIMIT_MS. */
  ready?: () => boolean;
  /** What it leaves out of the search, in words. */
  notes: () => string[];
  /** It knows of matches it left out: the count says "+". */
  more?: () => boolean;
}

export type ActiveFindQuery = FindQuery & { version: number };

/** The query in effect while the bar has one, for the parts that mount text for it, and the sources. */
export function createFindStore() {
  let active: ActiveFindQuery | undefined;
  let version = 0;
  const listeners = new Set<() => void>();
  const stepListeners = new Set<() => void>();
  const sources = new Set<FindSource>();
  return {
    get: () => active,
    /** Sets the query in effect, or none. Returns its version. */
    set: (query: FindQuery | undefined) => {
      active = query?.text ? { text: query.text, matchCase: query.matchCase, version: ++version } : undefined;
      for (const listener of [...listeners]) listener();
      return active?.version;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** A search is about to move to a match: a scroll the find makes wins over a held scroll position. */
    step: () => {
      for (const listener of [...stepListeners]) listener();
    },
    onStep: (listener: () => void) => {
      stepListeners.add(listener);
      return () => {
        stepListeners.delete(listener);
      };
    },
    register: (source: FindSource) => {
      sources.add(source);
      return () => {
        sources.delete(source);
      };
    },
    sources: () => [...sources],
  };
}
export type FindStore = ReturnType<typeof createFindStore>;

/** The page's store. */
export const findStore = createFindStore();

/** Typing searches after this pause. */
export const FIND_DEBOUNCE_MS = 120;
/** A search waits at most this long for the sources to mount their text, then searches what is there. */
export const FIND_READY_LIMIT_MS = 1500;
/**
 * A search that ran at FIND_READY_LIMIT_MS before the sources were ready keeps watching for them this much longer,
 * and searches again once they are. Its count says "+" until then.
 */
export const FIND_LATE_LIMIT_MS = 10_000;
/** The note while the count may be low: the search ran before the screen had mounted all its matching text. */
export const FIND_PARTIAL_NOTE = 'Matching text is still loading, so the count can be low. The search runs again when it has loaded.';

export interface FindClock {
  now: () => number;
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  /** Runs `callback` before the next frame (requestAnimationFrame in the page). */
  frame: (callback: () => void) => unknown;
  cancelFrame: (handle: unknown) => void;
}

const pageClock = (): FindClock => ({
  now: () => performance.now(),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
  frame: (callback) => window.requestAnimationFrame(callback),
  cancelFrame: (handle) => window.cancelAnimationFrame(handle as number),
});

export interface FindController {
  /** The bar opened, or ⌘F was pressed with it open: search again, as the screen may have changed. */
  open: () => void;
  command: (command: FindCommand) => void;
  result: (result: FindResult) => void;
  /** ⌘G and ⇧⌘G in the page. */
  step: (forward: boolean) => void;
  isOpen: () => boolean;
  /** For the browser checks: the query in effect has its count, and nothing waits. */
  settled: () => true | string;
}

/**
 * Runs the find: each query after a short pause, once the sources have mounted their text for it; Enter and the
 * buttons step from the active match. Results of an older request are dropped.
 */
export function createFindController(
  api: Pick<FindPageApi, 'search' | 'stop' | 'state'>,
  options: { dark: () => boolean; store?: FindStore; clock?: FindClock }
): FindController {
  const store = options.store ?? findStore;
  const clock = options.clock ?? pageClock();
  let open = false;
  let query: FindQuery = { text: '', matchCase: false };
  let result: { active: number; total: number; final: boolean } | undefined;
  /**
   * The match a step goes to. Chromium steps from its active match, and starts over from the top of the page when the
   * DOM under that match changed since (a diff drawing its highlighted lines replaces them). A step that lands
   * elsewhere, with the same total, steps on until it reaches this one, at most once round all the matches.
   */
  let target: { ordinal: number; forward: boolean; total: number; tries: number } | undefined;
  /** The request whose results count; undefined while a search is on its way. */
  let request: number | undefined;
  /** Each search, so a result that arrives before its request id is not lost. */
  let searches = 0;
  const early = new Map<number, FindResult>();
  let debounce: unknown;
  let waiting: { frame?: unknown; limit?: unknown } | undefined;
  /**
   * The search ran at the time limit before the sources were ready: the count may be low. It watches for them a while
   * longer (FIND_LATE_LIMIT_MS) and searches again once they are.
   */
  let late: { frame?: unknown; limit?: unknown; watching: boolean } | undefined;

  /** Every source has its text for the query in effect in the DOM. */
  const ready = () => store.sources().every((source) => source.ready?.() ?? true);

  function stopWaiting() {
    if (waiting?.frame !== undefined) clock.cancelFrame(waiting.frame);
    if (waiting?.limit !== undefined) clock.clearTimeout(waiting.limit);
    waiting = undefined;
  }

  function stopLate() {
    if (late?.frame !== undefined) clock.cancelFrame(late.frame);
    if (late?.limit !== undefined) clock.clearTimeout(late.limit);
    late = undefined;
  }

  /** Nothing waits to run: no typing pause, no wait for the sources, no late search. */
  function cancel() {
    if (debounce !== undefined) clock.clearTimeout(debounce);
    debounce = undefined;
    stopWaiting();
    stopLate();
  }

  function publish() {
    const sources = store.sources();
    const active = store.get();
    const state: FindBarState = {
      label: findCountLabel(query.text, result, !!late || (!!active && sources.some((source) => source.more?.()))),
      notes: active ? [...(late ? [FIND_PARTIAL_NOTE] : []), ...sources.flatMap((source) => source.notes())] : [],
      dark: options.dark(),
    };
    api.state(state);
  }

  function search(newSession: boolean, forward: boolean, correcting = false) {
    const text = query.text;
    if (!text) return;
    if (!correcting) target = undefined;
    // Only a step moves on from a match the reader is at; a query's first search leaves held scroll positions alone.
    if (!newSession) store.step();
    const mine = ++searches;
    request = undefined;
    void api.search(text, { forward, newSession, matchCase: query.matchCase }).then(
      (id) => {
        if (mine !== searches) return;
        request = id;
        const buffered = early.get(id);
        early.clear();
        if (buffered) take(buffered);
      },
      () => {
        if (mine === searches) early.clear();
      }
    );
  }

  function take(found: FindResult) {
    if (target && found.finalUpdate) {
      const { ordinal, forward, total, tries } = target;
      if (found.matches === total && found.activeMatchOrdinal !== ordinal && tries < total) {
        target.tries++;
        search(false, forward, true);
        return;
      }
      target = undefined;
    } else if (target) return;
    result = { active: found.activeMatchOrdinal, total: found.matches, final: found.finalUpdate };
    publish();
  }

  /**
   * Puts the query in effect, waits for the sources, then starts a new search. Each wait belongs to its query: a newer
   * query cancels it (`command`), so a search always runs with the text whose plan the sources mounted.
   */
  function apply() {
    cancel();
    const version = store.set(query);
    if (version === undefined) return;
    const text = query.text;
    const current = () => store.get()?.version === version && query.text === text;
    const go = (atLimit: boolean) => {
      stopWaiting();
      if (!current()) return;
      search(true, true);
      // Searched what was there before the sources were ready: the count may be low, so search again once they are.
      if (atLimit && !ready()) watchLate();
    };
    const watchLate = () => {
      const recheck = () => {
        if (!late?.watching) return;
        late.frame = undefined;
        if (!current()) {
          stopLate();
          return;
        }
        if (!ready()) {
          late.frame = clock.frame(recheck);
          return;
        }
        stopLate();
        search(true, true);
      };
      late = {
        watching: true,
        frame: clock.frame(recheck),
        // Past this, it stops watching; the count keeps its "+" and the note.
        limit: clock.setTimeout(() => {
          if (!late) return;
          if (late.frame !== undefined) clock.cancelFrame(late.frame);
          late = { watching: false };
          publish();
        }, FIND_LATE_LIMIT_MS),
      };
    };
    if (ready()) {
      go(false);
      return;
    }
    const check = () => {
      if (!waiting) return;
      if (ready()) go(false);
      else waiting.frame = clock.frame(check);
    };
    waiting = { frame: clock.frame(check), limit: clock.setTimeout(() => go(true), FIND_READY_LIMIT_MS) };
  }

  function clear() {
    cancel();
    searches++;
    request = undefined;
    result = undefined;
    target = undefined;
    early.clear();
    store.set(undefined);
    api.stop();
  }

  function step(forward: boolean) {
    if (!open || !query.text) return;
    // A query still waiting to run: run it now. Its first match is where the step goes. So too when the screen has text
    // to mount for it (a stream shown since the search; not one already found late), or when the search found nothing.
    const stale = (!late && !ready()) || (result?.final === true && result.total === 0);
    if (debounce !== undefined || waiting || !store.get() || stale) {
      apply();
      return;
    }
    // From the match the bar shows; a step already on its way moves on from where it goes.
    const from = target?.ordinal ?? result?.active ?? 0;
    const total = target?.total ?? result?.total ?? 0;
    search(false, forward);
    if (total > 1 && from > 0) target = { ordinal: forward ? (from % total) + 1 : ((from + total - 2) % total) + 1, forward, total, tries: 0 };
  }

  return {
    open() {
      open = true;
      if (query.text) apply();
      publish();
    },
    command(command) {
      if (command.type === 'close') {
        open = false;
        clear();
        publish();
        return;
      }
      if (command.type === 'step') {
        step(command.forward);
        return;
      }
      open = true;
      query = { text: command.text, matchCase: command.matchCase };
      if (!query.text) {
        clear();
        publish();
        return;
      }
      // A new query: the older one's wait for the sources, or its late search, ends with it.
      cancel();
      debounce = clock.setTimeout(apply, FIND_DEBOUNCE_MS);
    },
    result(found) {
      if (request === undefined) {
        // Its request id has not come back yet: keep the newest result of each request.
        early.set(found.requestId, found);
        return;
      }
      if (found.requestId !== request) return;
      take(found);
    },
    step,
    isOpen: () => open,
    settled() {
      if (!open || !query.text) return true;
      if (debounce !== undefined) return 'the query waits for typing to pause';
      if (waiting) return 'the search waits for the screen to mount matching text';
      if (late?.watching) return 'the search ran before the screen mounted matching text, and runs again once it has';
      if (request === undefined) return 'a search is on its way';
      if (target) return `a step is on its way to match ${target.ordinal}`;
      if (!result?.final) return 'the search has no final result yet';
      return true;
    },
  };
}
