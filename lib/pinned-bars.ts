/** How close to the pinning line an edge reads as a tie. Under a pixel's half: a pinned bar rests 1px above the line
 * (its sticky top is the file header's height less 1px and its air, globals.css), and must still read as pinned. */
export const PIN_TIE = 0.5;

/**
 * Whether a diff's hunk bar is pinned under its file header, read from its box (components/ChangesDiff.tsx): it is
 * pinned while it straddles the pinning line (the file header's bottom, less the bar's air) and shows in the view.
 * An edge within PIN_TIE of the line is a tie, answered `undefined`: the bar keeps the mark it has. With the scroller
 * at a fractional top, the IntersectionObserver marked a bar pinned whose box put its bottom 0.11px above the line;
 * read strictly, the bar stayed "misread" forever (macOS resize suite, after #802).
 */
export function pinnedByBox(box: { top: number; bottom: number }, line: number, viewBottom: number): boolean | undefined {
  if (Math.abs(box.bottom - line) < PIN_TIE || Math.abs(box.top - line) < PIN_TIE) return undefined;
  return box.bottom > line && box.top < viewBottom && box.top < line;
}
