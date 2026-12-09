import { diffGaps, markElsewhere, markHidden, sealedGaps, type DiffGap, type ElsewhereChange, type GapHunk, type GapPart, type HiddenChange, type HiddenTarget } from './diff-gaps';
import { symbolNoteLines, type SymbolNote } from './symbol-notes';
import type { InlineExplanation } from './types';
import { outlineListing, type OutlineListing } from './outline-listing';
import { outlineEntries, sectionSymbols } from './section-symbols';
import { TOP_LEVEL_ID, type ChangedSymbol } from './symbol-outline';
import type { SyntaxDefinition } from './syntax-scope';
import type { MoveMark } from './moved-symbols-core';
import {
  CRUMB_KEYWORD_MAX,
  CRUMB_TEXT_MAX,
  NOTE_TEXT_MAX,
  OUTLINE_ID_MAX,
  SECTION_SYMBOL_NAME_MAX,
  SNAPSHOT_LIMITS,
  isCrumbKind,
  type SnapshotCrumb,
  type SnapshotGap,
  type SnapshotHiddenTarget,
  type SnapshotNote,
  type SnapshotNoteLink,
  type SnapshotOutlineSymbol,
  type SnapshotSectionSymbol,
} from './explanation-snapshot';
import { showHiddenCharacters } from './visible-characters';

/**
 * What a section's code column shows around its hunks that the exported reader cannot work out for itself, worked out
 * at export time with the tab's own code (lib/explanation-snapshot-build.ts):
 * - each file's outline of changed symbols (components/DiffOutline.tsx), from `outlineListing` over the file's
 *   tree-sitter definitions, as the tab's diff lists it once the file is parsed;
 * - the section's Symbols line under the prose (components/SectionSymbols.tsx), from those outlines through
 *   `outlineEntries` and `sectionSymbols`, as the line repeats them;
 * - the gaps that hold changes the section shows elsewhere or leaves out (#563), from `diffGaps`, `markElsewhere` and
 *   `markHidden`, as the tab's diff marks them.
 * Everything is clipped to what the validator keeps (lib/explanation-snapshot.ts), its hidden characters as markers, so
 * an export never fails on it.
 */

const clip = (text: string, limit: number) => {
  const shown = showHiddenCharacters(text);
  return shown.length > limit ? `${shown.slice(0, limit - 1)}…` : shown;
};

const crumbOf = (definition: SyntaxDefinition): SnapshotCrumb | undefined =>
  isCrumbKind(definition.kind)
    ? {
        kind: definition.kind,
        name: clip(definition.name, CRUMB_TEXT_MAX),
        crumb: clip(definition.crumb, CRUMB_TEXT_MAX),
        ...(definition.crumbKeyword ? { keyword: clip(definition.crumbKeyword, CRUMB_KEYWORD_MAX) } : {}),
      }
    : undefined;

function outlineSymbol(symbol: ChangedSymbol): SnapshotOutlineSymbol | undefined {
  const own = crumbOf(symbol.definition);
  if (!own || symbol.id.length > OUTLINE_ID_MAX || symbol.first.line < 1) return undefined;
  return {
    id: symbol.id,
    change: symbol.change,
    ...own,
    parents: symbol.parents.slice(-SNAPSHOT_LIMITS.crumbs).flatMap((parent) => crumbOf(parent) ?? []),
    side: symbol.first.side,
    line: symbol.first.line,
    added: symbol.added,
    deleted: symbol.deleted,
  };
}

/** A file's definitions as the tab's diff hands them to its outline (components/useDiffFileModel.tsx `fileDefinitions`). */
export function outlineDefinitions(
  definitions: { after?: readonly SyntaxDefinition[]; before?: readonly SyntaxDefinition[] } | undefined,
  status: string | undefined
): { after?: readonly SyntaxDefinition[]; before?: readonly SyntaxDefinition[] } {
  // An added file has no old side, so every symbol in it is added; a deleted file has no new side.
  if (status === 'added') return { after: definitions?.after, before: definitions?.after && [] };
  if (status === 'deleted') return { after: definitions?.before && [], before: definitions?.before };
  return { after: definitions?.after, before: definitions?.before };
}

/**
 * A file's outline, as the tab's diff lists it (lib/outline-listing.ts): undefined while the file has no definitions,
 * as the tab shows none for a file without a grammar. With the listing, for the section's Symbols line.
 */
export function snapshotOutline(
  hunks: readonly GapHunk[],
  definitions: { after?: readonly SyntaxDefinition[]; before?: readonly SyntaxDefinition[] } | undefined,
  status: string | undefined,
  /** The file's moves (#398), and the changed lines the reader's appearance hides as quiet (#396). */
  { marks, quietLines }: { marks?: readonly MoveMark[]; quietLines?: ReadonlySet<string> } = {}
): { symbols: SnapshotOutlineSymbol[]; listing: OutlineListing } | undefined {
  const listing = outlineListing(hunks, outlineDefinitions(definitions, status), { marks, quietLines });
  if (!listing) return undefined;
  const symbols = listing.symbols.flatMap((symbol) => outlineSymbol(symbol) ?? []).slice(0, SNAPSHOT_LIMITS.outlinePerFile);
  return { symbols, listing };
}

/** A file block's outline, for the section's Symbols line: its diff's path and its path in the repository. */
export interface BlockOutline {
  filePath: string;
  path: string;
  listing: OutlineListing;
}

/** The section's Symbols line (components/SectionSymbols.tsx): what its blocks' outlines list, in the line's order. */
export function snapshotSectionSymbols(blocks: readonly BlockOutline[]): SnapshotSectionSymbol[] {
  const paths = new Map(blocks.map((block) => [block.filePath, block.path]));
  const listed = blocks.map(({ filePath, listing }) => {
    // Each entry's changed lines, the top level's too, as the diff publishes them (components/useDiffFileModel.tsx).
    const lines = new Map(listing.lines);
    if (listing.top) lines.set(TOP_LEVEL_ID, listing.top.lines);
    return outlineEntries({ symbols: listing.symbols, lines }, filePath);
  });
  return sectionSymbols(listed)
    .filter((symbol) => symbol.goTo.line >= 1)
    .slice(0, SNAPSHOT_LIMITS.sectionSymbols)
    .map((symbol) => ({
      name: clip(symbol.name, SECTION_SYMBOL_NAME_MAX),
      change: symbol.change,
      path: paths.get(symbol.filePath) ?? symbol.filePath,
      side: symbol.goTo.side,
      line: symbol.goTo.line,
    }));
}

/** A line note as the tab's diff takes it (lib/inline-explanations.ts), already checked against the section's hunks. */
type LineNote = Pick<InlineExplanation, 'side' | 'line' | 'text'>;

/** The lines each shown hunk has, by side: `after:12`, `before:9`. */
function hunkLines(hunk: GapHunk): Set<string> {
  const lines = new Set<string>();
  let oldLine = hunk.oldStart,
    newLine = hunk.newStart;
  for (const row of hunk.rows) {
    if (row.type !== '+') lines.add(`before:${oldLine++}`);
    if (row.type !== '-') lines.add(`after:${newLine++}`);
  }
  return lines;
}

/**
 * A file block's inline explanations, as the tab's diff places them (components/ChangesDiff.tsx, ReviewDiff): each
 * symbol note right above its symbol where a shown hunk changes it (lib/symbol-notes.ts `symbolNoteLines`), above the
 * hunk's first row or under the row before the symbol; each line note under its own line, where a hunk shows it. A
 * note with no place in the shown hunks is left out, as the tab shows none. Per hunk: its notes, in the tab's order
 * (line notes, then symbol notes under a row), and the rows its HTML needs an annotation slot under.
 */
export function snapshotNotes(
  hunks: readonly GapHunk[],
  { symbols, lines }: { symbols: readonly SymbolNote[]; lines: readonly LineNote[] },
  links: (text: string) => SnapshotNoteLink[] = () => []
): { notes: (SnapshotNote[] | undefined)[]; annotations: ({ side: 'after' | 'before'; line: number }[] | undefined)[] } {
  const notes: SnapshotNote[][] = hunks.map(() => []);
  const shown = hunks.map(hunkLines);
  const owner = (at: { side: 'after' | 'before'; line: number }) => shown.findIndex((set) => set.has(`${at.side}:${at.line}`));
  const withLinks = <T extends SnapshotNote>(note: T, text: string): T => {
    const found = links(text).slice(0, SNAPSHOT_LIMITS.noteLinks);
    return found.length ? { ...note, links: found } : note;
  };
  // Line notes first: on a row, the tab stacks a row's own notes above a symbol's note under it.
  const seen = new Set<string>();
  for (const note of lines) {
    const at = { side: note.side === 'LEFT' ? ('before' as const) : ('after' as const), line: note.line };
    const index = owner(at);
    if (index < 0) continue;
    const text = clip(note.text, NOTE_TEXT_MAX);
    if (seen.has(`${at.side}:${at.line}:${text}`)) continue;
    seen.add(`${at.side}:${at.line}:${text}`);
    notes[index].push(withLinks({ kind: 'line', text, at }, text));
  }
  const parts: GapPart[] = hunks.map((hunk, index) => ({ kind: 'hunk', key: String(index), hunk }));
  for (const [note, place] of symbolNoteLines(parts, symbols)) {
    if (!note.does) continue;
    const at = 'hunk' in place ? ('lead' as const) : { side: place.side, line: place.line };
    const index = at === 'lead' ? Number((place as { hunk: string }).hunk) : owner(at);
    if (!(index >= 0 && index < hunks.length)) continue;
    // Linked from the text as stored (clipped, hidden characters as markers): what the reader looks its spans up by.
    const does = clip(note.does, NOTE_TEXT_MAX);
    const changed = note.changed ? clip(note.changed, NOTE_TEXT_MAX) : undefined;
    notes[index].push(
      withLinks(
        {
          kind: 'symbol',
          key: clip(note.key, 200),
          name: clip(note.name, SECTION_SYMBOL_NAME_MAX),
          change: note.change,
          side: note.side,
          start: note.start,
          does,
          ...(changed ? { changed } : {}),
          at,
        },
        `${does} ${changed ?? ''}`
      )
    );
  }
  return {
    notes: notes.map((list) => (list.length ? list.slice(0, SNAPSHOT_LIMITS.notesPerHunk) : undefined)),
    annotations: notes.map((list) => {
      const rows = new Map<string, { side: 'after' | 'before'; line: number }>();
      for (const note of list.slice(0, SNAPSHOT_LIMITS.notesPerHunk)) if (note.at !== 'lead') rows.set(`${note.at.side}:${note.at.line}`, note.at);
      return rows.size ? [...rows.values()] : undefined;
    }),
  };
}

/**
 * The gaps of a file block that hold changes the section does not show, as the tab's diff marks them
 * (components/useDiffFileModel.tsx): a block that reveals nothing (added, deleted, LFS) has gaps only where its section
 * leaves changes out (`sealedGaps`); any other, the topic's gaps, with the changes its file's other blocks show
 * (`markElsewhere`) and those other sections show or no section does (`markHidden`). `target` gives each hidden
 * change's place in the export, or undefined to leave it unnamed (a section that is not exported).
 */
export function snapshotGaps(
  hunks: GapHunk[],
  {
    hidden,
    elsewhere,
    expandable,
    afterLines,
  }: { hidden: readonly HiddenChange[]; elsewhere?: readonly ElsewhereChange[]; expandable: boolean; afterLines?: number },
  target: (target: HiddenTarget) => SnapshotHiddenTarget | undefined
): { hunks: (SnapshotGap | undefined)[]; trailing?: SnapshotGap } {
  let gaps: DiffGap[] | undefined;
  if (!expandable) {
    const sealed = hidden.length ? sealedGaps(hunks) : undefined;
    gaps = sealed && markHidden(sealed, hunks, hidden);
  } else {
    const all = diffGaps(hunks, afterLines, { partial: true });
    gaps = all && markHidden(markElsewhere(all, elsewhere), hunks, hidden);
  }
  const out: (SnapshotGap | undefined)[] = hunks.map(() => undefined);
  let trailing: SnapshotGap | undefined;
  for (const gap of gaps ?? []) {
    const targets = (gap.hiddenIn ?? []).map(target);
    // A change whose place the export cannot name still shows as hidden here, never as nothing.
    const unnamed = targets.some((one) => !one);
    const hiddenIn = targets
      .flatMap((one) => one ?? [])
      .filter((one) => one.kind === 'section' || (one.lines >= 1 && one.start >= 1 && one.end >= one.start))
      .slice(0, SNAPSHOT_LIMITS.hiddenTargets)
      .map((one) => (one.kind === 'section' ? { ...one, names: one.names.slice(0, SNAPSHOT_LIMITS.sliceNames).map((name) => clip(name, 300)) } : one));
    const marked: SnapshotGap = {
      ...(hiddenIn.length ? { hiddenIn } : {}),
      ...(gap.elsewhere !== undefined ? { elsewhere: gap.elsewhereLine !== undefined && gap.elsewhereLine >= 1 ? { line: gap.elsewhereLine } : {} } : {}),
      ...(unnamed ? { unnamed: true as const } : {}),
    };
    if (!marked.hiddenIn && !marked.elsewhere && !marked.unnamed) continue;
    if (gap.index >= hunks.length) trailing = marked;
    else out[gap.index] = marked;
  }
  return { hunks: out, ...(trailing ? { trailing } : {}) };
}
