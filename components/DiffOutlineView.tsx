import { useId, useSyncExternalStore, type ReactNode } from 'react';
import { Check, ChevronRight, SquareDot, SquareMinus, SquarePlus } from 'lucide-react';
import { isBody, isPseudo, isTopLevel, outlineSummary, spokenSymbol, type ChangedSymbol, type SymbolChange } from '../lib/symbol-outline';
import { definitionNoun } from '../lib/hunk-scopes';

/**
 * A file's outline of changed symbols as it is drawn (components/DiffOutline.tsx has the review state around it): the
 * bar with its summary and first symbols, and the list it expands to. Without `review` it is read-only, with no ticks
 * or progress: the exported reader's outline (components/ExplanationSnapshotView.tsx).
 */

/** Collapsed, the bar names this many symbols, then "+N more". */
const SHOWN_COLLAPSED = 4;

// One expanded state for every outline: a reviewer who reads outlines wants them all open.
let expanded = false;
const listeners = new Set<() => void>();
export const setOutlinesExpanded = (value: boolean) => {
  expanded = value;
  for (const listener of listeners) listener();
};
export const useOutlinesExpanded = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => expanded
  );

export const MARKERS: Record<SymbolChange, { Icon: typeof SquarePlus; label: string }> = {
  added: { Icon: SquarePlus, label: 'Added' },
  modified: { Icon: SquareDot, label: 'Modified' },
  removed: { Icon: SquareMinus, label: 'Removed' },
};

/** A symbol's change as the outline marks it, here and under an Explanation section's prose (SectionSymbols). */
export function Marker({ change }: { change: SymbolChange }) {
  const { Icon } = MARKERS[change];
  return <Icon className="diff-outline-marker" data-change={change} size={13} strokeWidth={2} aria-hidden="true" />;
}

/**
 * A symbol in words: "function merge". The file's top-level changes (TOP_LEVEL_ID) lead the list as one more entry,
 * "Imports" or "Top level", ticked and counted like a symbol (lib/tree-symbol-review.ts), so this bar's "x/y viewed"
 * and the Changes tree's count agree. A container's own lines are its body, "Store · body"; the container itself is
 * no entry, as it is no review item.
 */
export const named = (symbol: ChangedSymbol) =>
  isTopLevel(symbol)
    ? `${symbol.definition.name.toLowerCase()} changes`
    : isBody(symbol)
      ? symbol.definition.crumb
      : `${definitionNoun(symbol.definition)} ${symbol.definition.name}`;

/** A symbol's name as its crumb shows it: the kind word tinted as the syntax theme tints keywords. */
function SymbolName({ symbol }: { symbol: ChangedSymbol }) {
  const { crumb, crumbKeyword } = symbol.definition;
  if (!crumbKeyword || !crumb.startsWith(`${crumbKeyword} `)) return <code>{crumb}</code>;
  return (
    <code>
      <span className="diff-gap-kind">{crumbKeyword}</span> {crumb.slice(crumbKeyword.length + 1)}
    </code>
  );
}

/** The review state an outline shows in Changes and in Explanation topics: each symbol's Viewed tick and progress. */
export interface OutlineReview {
  /** Each symbol's tick, in order. */
  viewed: readonly boolean[];
  /** The ticks follow the file's own Viewed (lib/symbol-file-sync.ts). */
  synced: boolean;
  fileViewed: boolean;
  onMarkFileViewed?: () => void;
  markFileLabel?: string;
  tick: (symbol: ChangedSymbol, on: boolean) => void;
  /** The item under review: its go button says Enter comments on it. */
  current: (symbol: ChangedSymbol) => boolean;
  /** After an unticked symbol: how much of it the reader has read, or that it changed since it was viewed. */
  note: (symbol: ChangedSymbol) => ReactNode;
}

export function OutlineView({
  symbols,
  fileName,
  onGo,
  quiet = 0,
  review,
}: {
  symbols: readonly ChangedSymbol[];
  fileName: string;
  onGo: (symbol: ChangedSymbol) => void;
  /** Symbols left out because their every change is formatting or comments the reader hides (#396). */
  quiet?: number;
  /** Without it, the outline is read-only: no ticks, no progress. */
  review?: OutlineReview;
}) {
  const open = useOutlinesExpanded();
  const listId = useId();
  const viewed = review?.viewed ?? [];
  const done = viewed.filter(Boolean).length;
  const all = symbols.length > 0 && done === symbols.length;
  // Symbols whose changes are all hidden as noise are left out, and counted, so the outline stays honest.
  const quietNote = quiet > 0 ? `${quiet} ${quiet === 1 ? 'symbol' : 'symbols'} with quiet changes only` : undefined;
  const summary = !symbols.some((symbol) => !isPseudo(symbol)) && quietNote ? 'No functions or classes changed beyond quiet changes' : outlineSummary(symbols);
  const go = (symbol: ChangedSymbol) => (
    <button
      type="button"
      className="diff-outline-go"
      data-symbol={symbol.id}
      aria-label={`Go to ${isPseudo(symbol) ? named(symbol) : spokenSymbol(symbol)}`}
      title={`Go to ${named(symbol)}${review?.current(symbol) ? ' · Enter to comment' : ''}`}
      onClick={() => onGo(symbol)}
    >
      <SymbolName symbol={symbol} />
    </button>
  );
  // Collapsed, the bar previews the definitions the summary names; the top-level entry, with its tick, is in the list
  // (and counts in "x/y viewed"), and is a chip only when the file changes nothing else.
  const definitions = symbols.filter((symbol) => !isTopLevel(symbol));
  const chips = (definitions.length ? definitions : symbols).slice(0, SHOWN_COLLAPSED);
  const rest = (definitions.length || symbols.length) - SHOWN_COLLAPSED;
  return (
    <section
      className="diff-outline"
      data-expanded={open || undefined}
      data-empty={symbols.length ? undefined : ''}
      aria-label={`Changed symbols in ${fileName}`}
    >
      <div className="diff-outline-bar">
        {symbols.length ? (
          <button
            type="button"
            className="diff-outline-toggle"
            aria-expanded={open}
            aria-controls={listId}
            title={open ? 'Hide the outline' : review ? 'Show the outline, with a Viewed tick for each symbol' : 'Show the outline'}
            onClick={() => setOutlinesExpanded(!open)}
          >
            <ChevronRight className="diff-outline-chevron" size={14} aria-hidden="true" />
            <span className="diff-outline-summary">{summary}</span>
          </button>
        ) : (
          <span className="diff-outline-summary diff-outline-quiet">{summary}</span>
        )}
        {!open && symbols.length > 0 && (
          <ul className="diff-outline-chips" aria-label="Symbols">
            {chips.map((symbol) => {
              const seen = viewed[symbols.indexOf(symbol)];
              return (
                <li key={symbol.id} className="diff-outline-chip" data-change={symbol.change} data-viewed={seen || undefined}>
                  <Marker change={symbol.change} />
                  {go(symbol)}
                  {seen && <Check className="diff-outline-check" size={12} aria-label="Viewed" />}
                  {!seen && review?.note(symbol)}
                </li>
              );
            })}
            {rest > 0 && (
              <li className="diff-outline-chip">
                <button type="button" className="diff-outline-more" aria-expanded={false} aria-controls={listId} onClick={() => setOutlinesExpanded(true)}>
                  +{rest} more
                </button>
              </li>
            )}
          </ul>
        )}
        {quietNote && (
          <span className="diff-outline-quiet diff-outline-noise" data-outline-quiet={quiet} title="Their changes are formatting or comments that Diff appearance hides; the diff shows each as a bar.">
            {quietNote}
          </span>
        )}
        {review && symbols.length > 0 && (
          <span className="diff-outline-end">
            {all && !review.fileViewed && review.synced ? (
              // The file follows its ticks: no offer to mark it. All ticked and not Viewed is a file the reader
              // unviewed by hand; its header's checkbox marks it again, as does the next tick.
              <span className="diff-outline-progress">All viewed</span>
            ) : all && !review.fileViewed && review.onMarkFileViewed ? (
              <>
                <span className="diff-outline-progress">All viewed</span>
                <button type="button" className="diff-outline-mark" onClick={review.onMarkFileViewed}>
                  {review.markFileLabel ?? 'Mark file viewed'}
                </button>
              </>
            ) : (
              <span className="diff-outline-progress" aria-label={`${done} of ${symbols.length} symbols viewed`}>
                {done}/{symbols.length} viewed
              </span>
            )}
          </span>
        )}
      </div>
      {open && symbols.length > 0 && (
        <ul id={listId} className="diff-outline-list" aria-label="Symbols">
          {symbols.map((symbol, index) => (
            <li key={symbol.id} className="diff-outline-row" data-change={symbol.change} data-viewed={viewed[index] || undefined}>
              {review && (
                <label className="diff-outline-tick-target">
                  <input
                    type="checkbox"
                    className="diff-outline-tick"
                    checked={viewed[index]}
                    // A Viewed file's symbols untick when the file follows them, which unviews the file.
                    disabled={review.fileViewed && !review.synced}
                    aria-label={`Viewed ${named(symbol)}`}
                    onChange={(event) => review.tick(symbol, event.target.checked)}
                  />
                </label>
              )}
              <Marker change={symbol.change} />
              <span className="sr-only">{MARKERS[symbol.change].label}</span>
              {go(symbol)}
              {!viewed[index] && review?.note(symbol)}
              {symbol.parents.length > 0 && (
                <span className="diff-outline-parents" aria-hidden="true">
                  in {symbol.parents.map((parent) => parent.crumb).join(' › ')}
                </span>
              )}
              <span className="diff-outline-counts" aria-hidden="true">
                {symbol.added > 0 && <span className="diff-gap-added">+{symbol.added}</span>}
                {symbol.deleted > 0 && <span className="diff-gap-deleted">−{symbol.deleted}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
