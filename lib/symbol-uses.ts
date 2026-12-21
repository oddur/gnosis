/**
 * A linked name's uses: hovering a name in a diff that goes to a changed symbol tints every name in the same view that
 * goes to the same symbol (an Explanation section's code, a Changes file, an exported section). Shared by the app's
 * diffs (components/DiffSymbolLinks.tsx) and the exported reader (components/ExplanationSnapshotView.tsx), which find
 * names their own way and paint them here, with one CSS highlight and one rule (`SYMBOL_USES_CSS`, in ChangesDiff's
 * stylesheet, which exports carry too).
 *
 * Cost: uses are found once per hovered symbol, never per pointer move, over a bounded set of rows the caller gives
 * (the rows on screen in the app), and at most `MAX_SYMBOL_USES` are tinted.
 */

export const SYMBOL_USES = 'gnosis-symbol-uses';
/** The most uses one hover tints. */
export const MAX_SYMBOL_USES = 200;

/** The tint, as the diffs' stylesheet draws it: a highlight takes colours only, so a background in the link colour. */
export const SYMBOL_USES_CSS = `::highlight(${SYMBOL_USES}) { background-color: color-mix(in srgb, var(--ring, currentColor) 24%, transparent); }`;

/** A name in a row: where it is, and the symbol it goes to, as a key the hovered name's is compared with. */
export interface SymbolUse {
  key: string;
  range: () => Range | undefined;
}

/**
 * The ranges of the names among `rows` that go where `key` goes, in order, at most `limit`. `names` gives a row's
 * linking names; it is asked only until the limit is reached.
 */
export function symbolUses<Row>(rows: Iterable<Row>, names: (row: Row) => Iterable<SymbolUse>, key: string, limit = MAX_SYMBOL_USES): Range[] {
  const found: Range[] = [];
  for (const row of rows) {
    for (const name of names(row)) {
      if (name.key !== key) continue;
      const range = name.range();
      if (range) found.push(range);
      if (found.length >= limit) return found;
    }
  }
  return found;
}

/** Whether this browser paints CSS highlights: older Firefox and Safari, which an export may open in, do not. */
export const highlightsSupported = () => typeof Highlight !== 'undefined' && typeof CSS !== 'undefined' && !!(CSS as { highlights?: unknown }).highlights;

/** Owners of the painted uses: the last hover wins; clearing someone else's is a no-op. */
let painted: { owner: object; highlight: Highlight } | undefined;

/** Tints `ranges` as the uses of the hovered name, for `owner` (a diff view); no ranges clears its tint. */
export function paintSymbolUses(owner: object, ranges: readonly Range[]) {
  // Without highlights there is no tint, and nothing else (a peek) waits on it.
  if (!highlightsSupported()) return;
  if (!ranges.length) {
    clearSymbolUses(owner);
    return;
  }
  const highlight = new Highlight(...ranges);
  CSS.highlights.set(SYMBOL_USES, highlight);
  painted = { owner, highlight };
  // For the browser checks: how many uses the hovered name has.
  document.documentElement.dataset.symbolUses = String(ranges.length);
}

export function clearSymbolUses(owner: object) {
  if (painted?.owner !== owner || !highlightsSupported()) return;
  if (CSS.highlights.get(SYMBOL_USES) === painted.highlight) CSS.highlights.delete(SYMBOL_USES);
  painted = undefined;
  delete document.documentElement.dataset.symbolUses;
}

/** A symbol target's key: its PR, file and review item, so the same name in another PR's file is another symbol. */
export const symbolUseKey = (target: { url: string; path: string; id: string }) => `${target.url}\u0000${target.path}\u0000${target.id}`;
