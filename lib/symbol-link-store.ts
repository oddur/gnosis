import type { SymbolLinkFile } from './symbol-links';

/**
 * What symbol links resolve against, per review subject (lib/symbol-links.ts): the PR's changed files whose symbols are
 * known, and whether that is every changed file. Changes publishes it from the caches it already fills (its prefetch,
 * the files on screen), with a watch that says when more land; nothing here reads or parses a file. Kept small: the
 * Markdown renderers import it.
 *
 * A source outlives the Changes view that published it: hidden in an <Activity> (another tab), Changes runs its effect
 * cleanups, but its files stay right and the other tabs keep linking. The subject's scope withdraws it when the PR view
 * itself goes (components/SymbolLink.tsx `SymbolLinkProvider`); a Changes shown again publishes anew.
 */
export interface SymbolLinkSnapshot {
  files: readonly SymbolLinkFile[];
  /** Every changed file of the subject is in `files`, or known to list no symbols. */
  complete: boolean;
}
interface Source {
  read: () => SymbolLinkSnapshot;
  stopWatch: () => void;
}
const sources = new Map<string, Source>();
const versions = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
const EMPTY: SymbolLinkSnapshot = { files: [], complete: false };

const notify = (scope: string) => {
  versions.set(scope, (versions.get(scope) ?? 0) + 1);
  for (const listener of listeners.get(scope) ?? []) listener();
};

/**
 * Publishes a subject's files, replacing what was there. `watch` calls its argument when more symbols are known, and
 * returns its stop; it runs until the subject is withdrawn or published again.
 */
export function publishSymbolLinks(
  scope: string,
  read: () => SymbolLinkSnapshot,
  watch: (changed: () => void) => () => void
) {
  sources.get(scope)?.stopWatch();
  const source: Source = { read, stopWatch: () => {} };
  sources.set(scope, source);
  source.stopWatch = watch(() => {
    if (sources.get(scope) === source) notify(scope);
  });
  notify(scope);
}

/** The subject's view is gone: its links go with it. */
export function withdrawSymbolLinks(scope: string) {
  const source = sources.get(scope);
  if (!source) return;
  source.stopWatch();
  sources.delete(scope);
  notify(scope);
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
    if (!set.size) listeners.delete(scope);
  };
}

export const symbolLinksVersion = (scope: string) => versions.get(scope) ?? 0;

/** The subject's files whose symbols are known now; none when Changes has not published them. */
export const symbolLinkFiles = (scope: string): SymbolLinkSnapshot => sources.get(scope)?.read() ?? EMPTY;
