import type { SymbolLinkFile } from './symbol-links';

/**
 * What symbol links resolve against, per review subject (lib/symbol-links.ts): the PR's changed files whose symbols are
 * known, and whether that is every changed file. Changes publishes it from the caches it already fills (its prefetch,
 * the files on screen), with a watch that says when more land; nothing here reads or parses a file. Kept small: the
 * Markdown renderers import it.
 *
 * A source outlives the Changes view that published it: hidden in an <Activity> (another tab), Changes runs its effect
 * cleanups, but its files stay right and the other tabs keep linking. The subject's scope (components/SymbolLink.tsx
 * `SymbolLinkProvider`) withdraws it when the PR view's effects clean up, and revives it when they run again: an outer
 * <Activity> (an app tab) that hides and shows the PR view brings its links back, though Changes, hidden in its own tab,
 * publishes nothing then. A withdrawn source waits, without its watch and held only weakly through its owner (the view's
 * ref), among the last few (`DORMANT`).
 */
export interface SymbolLinkSnapshot {
  files: readonly SymbolLinkFile[];
  /** Every changed file of the subject is in `files`, or known to list no symbols. */
  complete: boolean;
  /**
   * Every changed file of the subject, read or not, by path: a name with its file links before the rest are read only
   * when exactly one of them has that path (lib/symbol-links.ts). Without it, such a name waits for `complete`.
   */
  paths?: readonly string[];
  /**
   * While not complete: every word in the patches of the changed files whose symbols are not known. A bare name that is
   * none of them links (lib/symbol-links.ts). Undefined when some such file has no patch: then none links.
   */
  unreadNames?: ReadonlySet<string>;
  /** While not complete: the changed files that keep it so, and why (for state dumps). */
  blocking?: readonly { path: string; reason: string }[];
}
interface Source {
  read: () => SymbolLinkSnapshot;
  watch: (changed: () => void) => () => void;
  stopWatch: () => void;
  owner?: SymbolLinkOwner;
}
/** What publishes a source and reads it: a view's ref, held while the view lives, hidden or not. */
export interface SymbolLinkOwner {
  current: () => SymbolLinkSnapshot;
}
const sources = new Map<string, Source>();
/**
 * Withdrawn sources a scope can revive, oldest first. Only weakly: a hidden view still holds its owner, but a view that
 * is gone must not keep its PR's files alive here.
 */
const dormant = new Map<string, { owner: WeakRef<SymbolLinkOwner>; watch: Source['watch'] }>();
const DORMANT = 16;
const versions = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
const EMPTY: SymbolLinkSnapshot = { files: [], complete: false };

const notify = (scope: string) => {
  versions.set(scope, (versions.get(scope) ?? 0) + 1);
  for (const listener of listeners.get(scope) ?? []) listener();
};

function start(scope: string, source: Source) {
  sources.set(scope, source);
  source.stopWatch = source.watch(() => {
    if (sources.get(scope) === source) notify(scope);
  });
  notify(scope);
}

/**
 * Publishes a subject's files, replacing what was there. `watch` calls its argument when more symbols are known, and
 * returns its stop; it runs until the subject is withdrawn or published again.
 */
export function publishSymbolLinks(
  scope: string,
  read: () => SymbolLinkSnapshot,
  watch: (changed: () => void) => () => void,
  /** Given, a withdrawn source can be revived while its owner lives (an outer <Activity> hid the view). */
  owner?: SymbolLinkOwner
) {
  sources.get(scope)?.stopWatch();
  dormant.delete(scope);
  start(scope, { read, watch, stopWatch: () => {}, owner });
}

/** The subject's view is hidden or gone: its links go with it, and its source waits to be revived. */
export function withdrawSymbolLinks(scope: string) {
  const source = sources.get(scope);
  if (!source) return;
  source.stopWatch();
  sources.delete(scope);
  dormant.delete(scope);
  if (source.owner) dormant.set(scope, { owner: new WeakRef(source.owner), watch: source.watch });
  for (const key of dormant.keys()) {
    if (dormant.size <= DORMANT) break;
    dormant.delete(key);
  }
  notify(scope);
  if (!listeners.has(scope)) versions.delete(scope);
}

/** The subject's view shows again: what it last published links again, unless something newer is published. */
export function reviveSymbolLinks(scope: string) {
  const waiting = dormant.get(scope);
  if (!waiting || sources.has(scope)) return;
  dormant.delete(scope);
  const owner = waiting.owner.deref();
  if (owner) start(scope, { read: () => owner.current(), watch: waiting.watch, stopWatch: () => {}, owner });
}

/** What a source reads changed (new entries, settings): its links are worked out again. */
export const symbolLinksChanged = (scope: string) => {
  if (sources.has(scope)) notify(scope);
};

export function subscribeSymbolLinks(scope: string, listener: () => void): () => void {
  let set = listeners.get(scope);
  if (!set) listeners.set(scope, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size) return;
    listeners.delete(scope);
    if (!sources.has(scope)) versions.delete(scope);
  };
}

export const symbolLinksVersion = (scope: string) => versions.get(scope) ?? 0;

/** The subject's files whose symbols are known now; none when Changes has not published them. */
export const symbolLinkFiles = (scope: string): SymbolLinkSnapshot => sources.get(scope)?.read() ?? EMPTY;

/** Each published scope's state, for the browser checks' state dumps: how many files are read, and what blocks. */
export const symbolLinkDiagnostics = () =>
  [...sources].map(([scope, source]) => {
    const { files, complete, blocking } = source.read();
    return { scope, read: files.map((file) => file.path), complete, blocking: blocking ?? [] };
  });
