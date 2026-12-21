import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Ref } from 'react';
import { Marker } from './DiffOutlineView';
import {
  foldSymbols,
  onOutlines,
  outlineEntries,
  outlinesVersion,
  peekOutline,
  sectionSymbols,
  symbolCounts,
  type SectionSymbol,
} from '../lib/section-symbols';
import type { DiffSide } from '../lib/types';

const filesLabel = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

/** A file block of the section, as its code column shows it: where its outline is kept, and for which hunks. */
export interface SectionSymbolBlock {
  key: string;
  filePath: string;
  signature: string;
  /** The block's diff can have an outline: a file with a grammar, on in Settings. */
  outlined: boolean;
}

/**
 * The symbols an Explanation section changes, under its prose: exactly what the outlines above its code list, each in
 * the code face and marked added, modified or removed as they mark it; the first few named and the rest behind "+N
 * more". A symbol opens the section's code at it. Nothing shows until the code column has an outline, and nothing for
 * files without one.
 */
export function SectionSymbols({
  blocks,
  onGo,
}: {
  blocks: readonly SectionSymbolBlock[];
  onGo: (filePath: string, line: number, side: DiffSide) => void;
}) {
  // Told only when one of this section's blocks publishes.
  const keys = useMemo(() => blocks.map((block) => block.key), [blocks]);
  const subscribe = useCallback((listener: () => void) => onOutlines(keys, listener), [keys]);
  const version = useSyncExternalStore(subscribe, () => outlinesVersion(keys));
  const { symbols, unread } = useMemo(() => {
    // Files whose outline is not here: a collapsed (viewed) block's diff parses nothing, so it has none until opened.
    const missing = new Set<string>();
    const listed = blocks.map(({ key, filePath, signature, outlined }) => {
      const outline = peekOutline(key, signature);
      if (!outline && outlined) missing.add(filePath);
      return outline ? outlineEntries(outline, filePath) : [];
    });
    return { symbols: sectionSymbols(listed), unread: missing.size };
  }, [blocks, version]);
  const go = useCallback(
    (symbol: SectionSymbol) => onGo(symbol.filePath, symbol.goTo.line, symbol.goTo.side === 'after' ? 'RIGHT' : 'LEFT'),
    [onGo]
  );
  return <SectionSymbolList symbols={symbols} unread={unread} onGo={go} />;
}

/**
 * The Symbols line itself, from the symbols it names: the tab's (SectionSymbols, from its diffs' outlines) and the
 * exported reader's (components/ExplanationSnapshotView.tsx, from the outlines worked out at export time).
 */
export function SectionSymbolList({
  symbols,
  unread = 0,
  onGo,
}: {
  symbols: readonly SectionSymbol[];
  /** Files with a grammar whose outline is not here yet. */
  unread?: number;
  onGo: (symbol: SectionSymbol) => void;
}) {
  const [open, setOpen] = useState(false);
  const firstRest = useRef<HTMLButtonElement>(null);
  const focusRest = useRef(false);
  useEffect(() => {
    if (open && focusRest.current) firstRest.current?.focus();
    focusRest.current = false;
  }, [open]);
  if (!symbols.length) return null;
  const { shown, rest } = foldSymbols(symbols);
  const item = (symbol: SectionSymbol, ref?: Ref<HTMLButtonElement>) => (
    <li key={symbol.key} className="section-symbol" data-change={symbol.change}>
      <Marker change={symbol.change} />
      <button
        ref={ref}
        type="button"
        className="section-symbol-go"
        data-symbol={symbol.name}
        // The visible name first, then what the marker shows.
        aria-label={`${symbol.name}, ${symbol.change}, in ${symbol.filePath}`}
        title={`${symbol.change[0].toUpperCase()}${symbol.change.slice(1)} · ${symbol.filePath}:${symbol.goTo.line}`}
        onClick={() => onGo(symbol)}
      >
        <code>{symbol.name}</code>
      </button>
    </li>
  );
  return (
    <div
      className="section-symbols select-text"
      role="group"
      aria-label={`Symbols changed: ${symbolCounts(symbols)}${unread ? `, and in ${filesLabel(unread)} not read yet` : ''}`}
    >
      <span className="section-symbols-label" aria-hidden="true">
        Symbols
      </span>
      <ul className="section-symbols-list">
        {shown.map((symbol) => item(symbol))}
        {open && rest.map((symbol, index) => item(symbol, index === 0 ? firstRest : undefined))}
        {rest.length > 0 && (
          <li className="section-symbol">
            <button
              type="button"
              className="section-symbols-more"
              aria-expanded={open}
              onClick={() => {
                focusRest.current = !open;
                setOpen(!open);
              }}
            >
              {open ? 'Show fewer' : `+${rest.length} more`}
            </button>
          </li>
        )}
        {unread > 0 && (
          <li className="section-symbol section-symbols-unread" aria-hidden="true">
            and {filesLabel(unread)} not read yet
          </li>
        )}
      </ul>
    </div>
  );
}
