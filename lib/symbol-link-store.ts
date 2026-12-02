import type { SymbolLinkFile } from './symbol-links';

/**
 * What symbol links resolve against, per review subject (lib/symbol-links.ts): the PR's changed files whose symbols are
 * known. Changes publishes it from the caches it already fills (its prefetch, the files on screen) and says when more
 * land; nothing here reads or parses a file. Kept small: the Markdown renderers import it.
 */
interface Source {
  files: () => readonly SymbolLinkFile[];
}
const sources = new Map<string, Source>();
const versions = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();

const notify = (scope: string) => {
  versions.set(scope, (versions.get(scope) ?? 0) + 1);
  for (const listener of listeners.get(scope) ?? []) listener();
};

/** Publishes a subject's files; the returned function withdraws them (Changes closed). */
export function publishSymbolLinks(scope: string, files: () => readonly SymbolLinkFile[]): () => void {
  const source: Source = { files };
  sources.set(scope, source);
  notify(scope);
  return () => {
    if (sources.get(scope) !== source) return;
    sources.delete(scope);
    notify(scope);
  };
}

/** More of a subject's symbols are known (a parse landed): its links are worked out again. */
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
export const symbolLinkFiles = (scope: string): readonly SymbolLinkFile[] => sources.get(scope)?.files() ?? [];
