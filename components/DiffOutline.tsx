import { RefreshCw } from 'lucide-react';
import { useFileProgress } from '../lib/file-view-progress';
import { markReviewSymbols, useSymbolFileSync } from '../lib/symbol-file-sync';
import { isUpdated, useCarry } from '../lib/symbol-carry';
import { readingLabel, usePaging } from '../lib/review-paging';
import { useReviewFile, useReviewTarget } from '../lib/tree-symbol-sync';
import type { ChangedSymbol } from '../lib/symbol-outline';
import { OutlineView } from './DiffOutlineView';

export { Marker } from './DiffOutlineView';

/**
 * A file's outline of changed symbols (#394), right under its header, in Changes and in Explanation topics: what the
 * changes touch ("Changes 2 functions and a class") with each symbol named and marked added, modified or removed.
 * Choosing a symbol takes the reader to it as a pinned crumb does (ChangesDiff's navigator). Expanded, each symbol has
 * a Viewed tick, kept beside the file's own (lib/file-view-progress.ts); once every symbol is ticked, the outline
 * offers to mark the file Viewed. It never marks the file itself: Viewed collapses the file, which would take the code
 * away from under the reader.
 *
 * The bar is one code line tall whether it is waiting for the file's structure or shows the outline, so nothing below
 * it moves when the structure arrives; a file without a grammar has no outline at all.
 */
export interface OutlineProps {
  /** The symbols, once the file is parsed; undefined while it is not. */
  symbols?: readonly ChangedSymbol[];
  /** The file has a grammar and its structure is on its way. */
  pending?: boolean;
  /** The file's revision key: symbol ticks are kept under it. */
  fileKey: string;
  /** The file's name, for labels. */
  fileName: string;
  fileViewed?: boolean;
  onMarkFileViewed?: () => void;
  /** The mark button's words: "Mark this part seen" with Focused sections' parts (#564). */
  markFileLabel?: string;
  /** Takes the reader to the symbol. */
  onGo: (symbol: ChangedSymbol) => void;
  /** Symbols left out because their every change is formatting or comments the reader hides (#396). */
  quiet?: number;
}

/** An item V is paging through, with how much of it the reader has seen (lib/review-paging.ts). */
function Reading({ share }: { share: number }) {
  const label = readingLabel(share);
  return (
    <span className="diff-outline-reading" data-full={label.full || undefined} title={label.title}>
      {label.text}
    </span>
  );
}

/** An item that changed since the reader viewed it in an earlier revision (lib/symbol-carry.ts). */
function Updated() {
  return (
    <span className="diff-outline-updated" title="Changed since you viewed it">
      <RefreshCw size={12} aria-hidden="true" />
      Changed
      <span className="sr-only"> since you viewed it</span>
    </span>
  );
}

export function DiffOutline({ symbols, pending, fileKey, fileName, fileViewed = false, onMarkFileViewed, markFileLabel, onGo, quiet = 0 }: OutlineProps) {
  const synced = useSymbolFileSync(fileKey);
  useCarry();
  // The item V is paging through (lib/review-paging.ts): its chip says how much of it the reader has seen.
  const paging = usePaging();
  // The item under review, if it is here: its chip says Enter comments on it (lib/review-comment.ts).
  const target = useReviewTarget();
  const reviewFile = useReviewFile();
  const current = (symbol: ChangedSymbol) => !!target && reviewFile === fileKey && target.id === symbol.id;
  const readingShare = (symbol: ChangedSymbol) => (paging && paging.fileKey === fileKey && paging.id === symbol.id ? paging.share : undefined);
  const progress = useFileProgress();
  if (!symbols) {
    if (!pending) return null;
    return (
      <section className="diff-outline" data-pending="" aria-label={`Changed symbols in ${fileName}`}>
        <div className="diff-outline-bar">
          <span className="diff-outline-summary diff-outline-quiet">Reading structure…</span>
        </div>
      </section>
    );
  }
  const viewed = symbols.map((symbol) => fileViewed || progress.isSymbolViewed(fileKey, symbol.id));
  return (
    <OutlineView
      symbols={symbols}
      fileName={fileName}
      onGo={onGo}
      quiet={quiet}
      review={{
        viewed,
        synced,
        fileViewed,
        onMarkFileViewed,
        markFileLabel,
        // Through the file's sync (lib/symbol-file-sync.ts): in symbol mode the last tick marks the file, and an untick
        // of a Viewed file's symbol makes it unviewed. Elsewhere the ticks stay apart from the file, as before.
        tick: (symbol, on) => void markReviewSymbols(fileKey, [symbol.id], on),
        current,
        note: (symbol) => {
          const share = readingShare(symbol);
          if (share !== undefined) return <Reading share={share} />;
          return isUpdated(fileKey, symbol.id) ? <Updated /> : null;
        },
      }}
    />
  );
}
