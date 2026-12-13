import { CheckCheck } from 'lucide-react';
import { Button } from './ui/button';

/**
 * Viewed & next: marks what the file header is for viewed and goes on to the next unread file. One button for Changes'
 * file header (PrFileInspection) and the Explanation's file blocks (ReviewFileHeader), so both read and behave alike.
 * Narrow, the label goes to screen readers only, as the header's other actions do.
 */
export function ViewedNextButton({ onClick, label, title }: { onClick: () => void; label?: string; title?: string }) {
  return (
    <Button variant="outline" size="sm" data-viewed-next aria-label={label} title={title ?? label ?? 'Viewed & next'} onClick={onClick}>
      <CheckCheck size={14} aria-hidden="true" />
      <span className="changes-file-action-label">Viewed & next</span>
    </Button>
  );
}

/**
 * Where Changes' Viewed & next ended, with nothing unviewed after the file: how many files before it are unviewed,
 * read when the file renders so it follows marks made since, and a way to the first of them.
 */
export interface ViewedEnd {
  earlier: () => number;
  later: () => boolean;
  goFirst: () => void;
}

/**
 * Where Viewed & next ends: nothing unread after this file. It goes only forward, so it stays here and says so, under
 * the header it was pressed in: everything is read, or how many earlier ones are not, with Go to first, which goes back
 * only when chosen.
 */
export function ViewedEndNotice({
  earlier,
  noun,
  done,
  note,
  onGoFirst,
}: {
  /** Unread parts or files before this one. */
  earlier: number;
  /** What `earlier` counts, singular: "part" or "file". */
  noun: string;
  /** The line when nothing is left: "All read in this explanation". */
  done: string;
  /** A line under it, such as code left to finish in Changes. */
  note?: string;
  onGoFirst?: () => void;
}) {
  return (
    <div className="viewed-end-notice" role="status" data-earlier={earlier}>
      {earlier > 0 ? (
        <span>
          {earlier} earlier {earlier === 1 ? noun : `${noun}s`} still unread
          {onGoFirst && (
            <>
              <span aria-hidden="true"> · </span>
              <button type="button" className="viewed-end-first" data-go-first="" onClick={onGoFirst}>
                Go to first
              </button>
            </>
          )}
        </span>
      ) : (
        <span>{done}</span>
      )}
      {note && <span className="viewed-end-note">{note}</span>}
    </div>
  );
}
