import type { DiffHunk } from './types';
import { isBody, isTopLevel, type ChangedSymbol, type SymbolChange } from './symbol-outline';

/**
 * The symbols an Explanation section changes, for the line under its prose: exactly the entries the outlines above
 * its code list (components/DiffOutline.tsx, from lib/outline-listing.ts), marked added, modified or removed as they
 * mark them. The section's diffs publish their outlines here once they have them, so the line waits for the same
 * parses, hides the same quiet changes and lists a moved symbol once, as the outlines do; nothing is parsed twice and
 * nothing is guessed. A file without an outline adds nothing.
 */
export interface SectionSymbol {
  /** Unique in the section: the file and the outline entry's id. */
  key: string;
  filePath: string;
  change: SymbolChange;
  /** The symbol with the definitions around it: `Store.flush`, `resolvePaths › joins names`. */
  name: string;
  /** Where its change starts, to go to: the first new-side line, else (a removed symbol) the first old-side line. */
  goTo: { line: number; side: 'after' | 'before' };
}

/** An outline as a diff publishes it: its entries and their changed lines, for the hunks it was made from. */
export interface PublishedOutline {
  /** `outlineSignature()` of the block's hunks: an outline of other hunks (a regenerated section) is not this one. */
  signature: string;
  symbols: readonly ChangedSymbol[];
  lines?: ReadonlyMap<string, readonly string[]>;
}

/**
 * What a block's outline is for: its hunks, as the code column and the prose both have them, and the quiet changes
 * the reader hides (`noiseFilterOf`), so an outline made under another filter is not read.
 */
export const outlineSignature = (hunks: readonly Pick<DiffHunk, 'hunkHeader' | 'content'>[], filter: unknown) =>
  `${JSON.stringify(filter)}\u0002${hunks.map((hunk) => `${hunk.hunkHeader}\n${hunk.content}`).join('\u0001')}`;

const outlines = new Map<string, PublishedOutline>();
/** Blocks whose outline is kept, newest last. */
const KEPT_OUTLINES = 1_000;
/** Each key's listeners, and the keys published since they were last told. */
const listeners = new Map<string, Set<() => void>>();
const published = new Set<string>();
let version = 0;
const versions = new Map<string, number>();

/**
 * Keeps a diff block's outline under `key` (its review, section and block), for the section's Symbols line. An
 * outline that is not known yet keeps nothing. Kept after the diff unmounts: the code column mounts near the view only.
 */
export function publishOutline(key: string, outline: PublishedOutline | undefined) {
  if (!outline) return;
  const last = outlines.get(key);
  if (last && last.signature === outline.signature && last.symbols === outline.symbols && last.lines === outline.lines)
    return;
  outlines.delete(key);
  outlines.set(key, outline);
  for (const old of outlines.keys()) {
    if (outlines.size <= KEPT_OUTLINES) break;
    outlines.delete(old);
    versions.delete(old);
  }
  versions.set(key, ++version);
  // Each line hears of its own blocks only, once for the outlines a render publishes together.
  if (published.size === 0)
    queueMicrotask(() => {
      const told = new Set<() => void>();
      for (const changed of published)
        for (const listener of listeners.get(changed) ?? [])
          if (!told.has(listener)) {
            told.add(listener);
            listener();
          }
      published.clear();
    });
  published.add(key);
}

/** The block's outline, if one is kept for these hunks. */
export function peekOutline(key: string, signature: string): PublishedOutline | undefined {
  const outline = outlines.get(key);
  return outline?.signature === signature ? outline : undefined;
}

/** Calls `listener` when an outline is published under one of `keys`; the return stops it. */
export function onOutlines(keys: readonly string[], listener: () => void): () => void {
  for (const key of keys) {
    let set = listeners.get(key);
    if (!set) listeners.set(key, (set = new Set()));
    set.add(listener);
  }
  return () => {
    for (const key of keys) {
      const set = listeners.get(key);
      set?.delete(listener);
      if (set && !set.size) listeners.delete(key);
    }
  };
}
/** What these keys' outlines are now, for `useSyncExternalStore`: changes when one of them is published. */
export const outlinesVersion = (keys: readonly string[]) => keys.map((key) => versions.get(key) ?? 0).join(',');

/**
 * Names that read the same, told apart: in two files by the file's name (`flush (store.ts)`), and within one file
 * (overloads) by their place (`flush (2)`).
 */
export function distinctNames(symbols: readonly SectionSymbol[]): SectionSymbol[] {
  const byName = new Map<string, SectionSymbol[]>();
  for (const symbol of symbols) byName.set(symbol.name, [...(byName.get(symbol.name) ?? []), symbol]);
  const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  const renamed = new Map<SectionSymbol, string>();
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const files = new Set(same.map((symbol) => base(symbol.filePath)));
    const seen = new Map<string, number>();
    for (const symbol of same) {
      const file = files.size > 1 ? base(symbol.filePath) : '';
      const n = (seen.get(file) ?? 0) + 1;
      seen.set(file, n);
      const parts = [file, n > 1 ? String(n) : ''].filter(Boolean).join(', ');
      if (parts) renamed.set(symbol, `${symbol.name} (${parts})`);
    }
  }
  return symbols.map((symbol) => (renamed.has(symbol) ? { ...symbol, name: renamed.get(symbol) as string } : symbol));
}

/** The symbol with the definitions around it: `Store.flush`; tests read as their describe blocks, `parser › reads`. */
export function qualifiedSymbolName(symbol: Pick<ChangedSymbol, 'definition' | 'parents'>): string {
  const parts = [...symbol.parents, symbol.definition];
  const separator = parts.some((part) => part.kind === 'test') ? ' › ' : '.';
  return parts.map((part) => part.name).join(separator);
}

/**
 * One block's outline entries as the line names them. The top level (imports, statements) is no symbol. A container's
 * Body item (its own changed lines, beside its changed members) is the container: `Store`, modified.
 */
export function outlineEntries(
  outline: Pick<PublishedOutline, 'symbols' | 'lines'>,
  filePath: string
): SectionSymbol[] {
  return outline.symbols
    .filter((symbol) => !isTopLevel(symbol))
    .map((symbol) => {
      const lines = outline.lines?.get(symbol.id) ?? [];
      const after = lines.find((key) => key[0] === 'a');
      const before = lines.find((key) => key[0] === 'b');
      const goTo = after
        ? { line: Number(after.slice(1)), side: 'after' as const }
        : before
          ? { line: Number(before.slice(1)), side: 'before' as const }
          : symbol.first;
      const named = isBody(symbol)
        ? { definition: symbol.parents.at(-1) ?? symbol.definition, parents: symbol.parents.slice(0, -1) }
        : symbol;
      return {
        key: `${filePath}\u0000${symbol.id}`,
        filePath,
        change: symbol.change,
        name: qualifiedSymbolName(named),
        goTo,
      };
    });
}

// Changes to existing code come first: they are what a reviewer checks, and a big new file must not fold them away.
const ORDER: Record<SymbolChange, number> = { modified: 0, added: 1, removed: 2 };

/**
 * The section's symbols over its blocks, in the section's reading order: modified first, then added, then removed,
 * each in reading order. A symbol two blocks of a file list is named once, at the first.
 */
export function sectionSymbols(blocks: readonly (readonly SectionSymbol[])[]): SectionSymbol[] {
  const out: SectionSymbol[] = [];
  const seen = new Set<string>();
  for (const symbols of blocks)
    for (const symbol of symbols) {
      if (seen.has(symbol.key)) continue;
      seen.add(symbol.key);
      out.push(symbol);
    }
  // A stable sort: reading order within each change.
  return distinctNames(out.sort((a, b) => ORDER[a.change] - ORDER[b.change]));
}

/** Collapsed, the line names this many symbols, then "+N more". */
export const SHOWN_SYMBOLS = 6;

/**
 * The symbols the collapsed line names, and the rest behind "+N more". A fold that would hide one symbol shows it
 * instead: "+1 more" takes as much room as the name.
 */
export function foldSymbols<T>(symbols: readonly T[], shown = SHOWN_SYMBOLS): { shown: T[]; rest: T[] } {
  if (symbols.length <= shown + 1) return { shown: [...symbols], rest: [] };
  return { shown: symbols.slice(0, shown), rest: symbols.slice(shown) };
}

/** The counts in words, for the line's accessible name: "2 modified, 1 added". */
export function symbolCounts(symbols: readonly Pick<SectionSymbol, 'change'>[]): string {
  return (['modified', 'added', 'removed'] as const)
    .map((change) => [change, symbols.filter((symbol) => symbol.change === change).length] as const)
    .filter(([, n]) => n > 0)
    .map(([change, n]) => `${n} ${change}`)
    .join(', ');
}
