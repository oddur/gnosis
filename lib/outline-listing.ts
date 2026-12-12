import type { GapHunk } from './diff-gaps';
import type { MoveMark } from './moved-symbols-store';
import {
  bodyOwner,
  changedSymbolLines,
  changedSymbols,
  isBody,
  reviewItems,
  trivialSymbols,
  visibleSymbols,
  type ChangedSymbol,
} from './symbol-outline';
import type { SyntaxDefinition } from './syntax-scope';
import { movedAwayIds, topLevelChanges, topLevelSymbol, type TopLevelChanges } from './tree-symbols';

/** What a file's outline lists (components/DiffOutline.tsx), and each entry's changed lines. */
export interface OutlineListing {
  /** The changed symbols with a change that shows. */
  own: ChangedSymbol[];
  top?: TopLevelChanges;
  /** The outline's entries: the top level first, if any, then the review items. */
  symbols: ChangedSymbol[];
  /** Each entry's changed lines (`a12`, `b7`), the quiet ones left out. */
  lines?: Map<string, string[]>;
}

/**
 * The symbols a file's hunks change (#394), as its outline lists them, once the file is parsed. While the old side is
 * being parsed (`beforeParsing`) the outline waits for it, so its removed symbols are not first listed as modified ones;
 * an old side that never parses (a failed read, a language that is off) leaves only the new side's tree. The file's
 * top-level changes (imports, statements outside every definition) lead the list as one more entry, under
 * TOP_LEVEL_ID, so they are ticked, counted and gone to like a symbol, here and in the Changes tree alike.
 * Used by the diff (components/useDiffFileModel.tsx), whose outline an Explanation section's Symbols line repeats.
 */
export function outlineListing(
  hunks: readonly GapHunk[] | undefined,
  definitions: { after?: readonly SyntaxDefinition[]; before?: readonly SyntaxDefinition[] },
  {
    beforeParsing = false,
    quietLines,
    marks = [],
  }: {
    beforeParsing?: boolean;
    /** Changed lines the reader hides as noise (#396), as `a12` and `b7`. */
    quietLines?: ReadonlySet<string>;
    /** The file's moves (#398). */
    marks?: readonly MoveMark[];
  } = {}
): OutlineListing | undefined {
  if (!definitions.after || beforeParsing || !hunks) return undefined;
  const skip = quietLines && ((side: 'before' | 'after', line: number) => quietLines.has(`${side[0]}${line}`));
  const top = topLevelChanges(hunks, definitions, skip);
  // The same symbols as the Changes tree lists (lib/use-tree-symbols.ts): their kinds and folding from every line,
  // the quiet lines only deciding which show; else a hidden comment could unfold an added class here alone.
  const all = changedSymbols(hunks, definitions) ?? [];
  const visible = visibleSymbols(all, skip ? (changedSymbols(hunks, definitions, skip) ?? []) : all);
  const own = all.filter((symbol) => visible.has(symbol.id));
  // The review items, as the Changes tree has them: a container is none; its own lines, unless trivial (a brace or a
  // blank line between its changed methods, or quiet), are its Body item.
  // A moved symbol is one item, its new copy: the old copy here is none (lib/tree-symbols.ts `movedAwayIds`).
  const items = reviewItems(own, trivialSymbols(hunks, definitions, undefined, skip), movedAwayIds(own, marks));
  const lines = changedSymbolLines(hunks, definitions);
  // The lines a scroll must show: the quiet ones are hidden.
  if (lines && quietLines)
    for (const [id, keys] of lines)
      lines.set(
        id,
        keys.filter((key) => !quietLines.has(key))
      );
  // A body's lines are its container's own.
  for (const item of items) if (lines && isBody(item)) lines.set(item.id, lines.get(bodyOwner(item.id)) ?? []);
  return { own, top, symbols: top ? [topLevelSymbol(top), ...items] : items, lines };
}
