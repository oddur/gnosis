import type { DiffHunk, FileMetadata } from './types';
import { reviewGapHunks } from './review-gap-hunks';
import { reviewFileStatus } from './review-diff';
import { changedSymbolLines, changedSymbols, type ChangedSymbol, type SymbolChange } from './symbol-outline';
import type { SyntaxDefinition } from './syntax-scope';
import { definitionNoun } from './hunk-scopes';

/**
 * The symbols an Explanation section changes, for the line under its prose: each named and marked added, modified or
 * removed, as the file outline above the section's code marks them (components/DiffOutline.tsx). Only what
 * `changedSymbols()` finds in the section's own hunks, from the definitions its code column parsed: nothing is
 * guessed, and a file whose definitions are not known yet (or never will be) adds nothing.
 */
export interface SectionSymbol {
  /** Unique in the section: the file and the symbol's id. */
  key: string;
  filePath: string;
  change: SymbolChange;
  /** The symbol with the definitions around it: `Store.flush`, `resolvePaths › joins names`. */
  name: string;
  /** What it is, in words: "function flush in Store, added". */
  spoken: string;
  /** The first new-side line of its change, to go to; undefined for a removed symbol, or one that only deletes. */
  line?: number;
}

/** Definitions of one file revision's two sides, as the syntax-scope cache keeps them (`${fileKey}:after|before`). */
export interface KnownDefinitions {
  after?: readonly SyntaxDefinition[];
  before?: readonly SyntaxDefinition[];
}

const NONE: readonly SyntaxDefinition[] = [];

/**
 * The two sides' definitions as the code column's outline reads them (components/useDiffFileModel.tsx): an added file
 * has no old side, so every symbol in it is added, and a deleted file no new side. A modified file whose hunks delete
 * lines waits for the old side, as the outline does, so a removed symbol is never first listed as modified. Undefined
 * while what is needed is not known.
 */
export function outlineDefinitions(
  status: FileMetadata['status'] | undefined,
  known: KnownDefinitions,
  deletes: boolean
): KnownDefinitions | undefined {
  if (status === 'added') return known.after ? { after: known.after, before: NONE } : undefined;
  if (status === 'deleted') return known.before ? { after: NONE, before: known.before } : undefined;
  if (!known.after || (deletes && !known.before)) return undefined;
  return known;
}

/** A changed symbol of a section's file, with the first new-side line of its change to go to, if any. */
export type SectionFileSymbol = ChangedSymbol & { goTo?: number };

/**
 * One file's changed symbols in a section: `hunks` are the file's hunks the section shows (cut to its ranges, so a
 * change another section owns is not here), over every block of the file. Undefined while its definitions are not
 * known; an empty list when they are and nothing resolves.
 */
export function sectionFileSymbols(
  hunks: readonly DiffHunk[],
  status: FileMetadata['status'] | undefined,
  known: KnownDefinitions
): SectionFileSymbol[] | undefined {
  if (!hunks.length) return [];
  const fileStatus = reviewFileStatus(status, hunks);
  const gapHunks = reviewGapHunks([...hunks], { status: fileStatus }).hunks;
  const deletes = gapHunks.some((hunk) => hunk.rows.some((row) => row.type === '-'));
  const definitions = outlineDefinitions(fileStatus, known, deletes);
  if (!definitions) return undefined;
  const symbols = changedSymbols(gapHunks, definitions) ?? [];
  const lines = changedSymbolLines(gapHunks, definitions);
  return symbols.map((symbol) => {
    // A removed symbol's lines are old ones: the code shows its file.
    const added = symbol.change === 'removed' ? undefined : lines?.get(symbol.id)?.find((key) => key[0] === 'a');
    return added ? { ...symbol, goTo: Number(added.slice(1)) } : symbol;
  });
}

/** The symbol with the definitions around it: `Store.flush`; tests read as their describe blocks, `parser › reads`. */
export function qualifiedSymbolName(symbol: Pick<ChangedSymbol, 'definition' | 'parents'>): string {
  const parts = [...symbol.parents, symbol.definition];
  const separator = parts.some((part) => part.kind === 'test') ? ' › ' : '.';
  return parts.map((part) => part.name).join(separator);
}

// Changes to existing code come first: they are what a reviewer checks, and a big new file must not fold them away.
const ORDER: Record<SymbolChange, number> = { modified: 0, added: 1, removed: 2 };

/**
 * The section's symbols over its files, in the section's file order: modified first, then added, then removed, each
 * in reading order, so a reader sees what is new before what changed and what went.
 */
export function sectionSymbols(
  files: readonly { filePath: string; symbols: readonly SectionFileSymbol[] }[]
): SectionSymbol[] {
  const out: SectionSymbol[] = [];
  const seen = new Set<string>();
  for (const { filePath, symbols } of files)
    for (const symbol of symbols) {
      const key = `${filePath}\u0000${symbol.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const parent = symbol.parents.at(-1);
      out.push({
        key,
        filePath,
        change: symbol.change,
        name: qualifiedSymbolName(symbol),
        spoken: `${definitionNoun(symbol.definition)} ${symbol.definition.name}${parent ? ` in ${parent.name}` : ''}, ${symbol.change}`,
        line: symbol.goTo,
      });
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

/** The counts in words, for the line's accessible name: "2 added, 1 modified". */
export function symbolCounts(symbols: readonly Pick<SectionSymbol, 'change'>[]): string {
  return (['added', 'modified', 'removed'] as const)
    .map((change) => [change, symbols.filter((symbol) => symbol.change === change).length] as const)
    .filter(([, n]) => n > 0)
    .map(([change, n]) => `${n} ${change}`)
    .join(', ');
}
