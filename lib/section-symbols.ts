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

/** What a block's outline is for: its hunks, as the code column and the prose both have them. */
export const outlineSignature = (hunks: readonly Pick<DiffHunk, 'hunkHeader' | 'content'>[]) =>
  hunks.map((hunk) => `${hunk.hunkHeader}\n${hunk.content}`).join('\u0001');

const outlines = new Map<string, PublishedOutline>();
/** Blocks whose outline is kept, newest last. */
const KEPT_OUTLINES = 1_000;
const listeners = new Set<() => void>();
let version = 0;
let notifying = false;

/**
 * Keeps a diff block's outline under `key` (its section and block), for the section's Symbols line. An outline that
 * is not known yet keeps nothing. Kept after the diff unmounts: the code column mounts near the view only.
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
  }
  version++;
  // One render for the outlines a render publishes together.
  if (notifying) return;
  notifying = true;
  queueMicrotask(() => {
    notifying = false;
    for (const listener of listeners) listener();
  });
}

/** The block's outline, if one is kept for these hunks. */
export function peekOutline(key: string, signature: string): PublishedOutline | undefined {
  const outline = outlines.get(key);
  return outline?.signature === signature ? outline : undefined;
}

/** Calls `listener` when outlines are published; the return stops it. */
export function onOutlines(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** Changes with each published outline, for `useSyncExternalStore`. */
export const outlinesVersion = () => version;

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
  return out.sort((a, b) => ORDER[a.change] - ORDER[b.change]);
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
