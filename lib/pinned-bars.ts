/**
 * Whether a diff's hunk bar is pinned under its file header, read from its box (components/ChangesDiff.tsx): it is
 * pinned while it straddles the pinning line (the file header's bottom, less the bar's air) and shows in the view. A
 * pinned bar rests 1px above the line (its sticky top is the header's height less 1px and its air, globals.css).
 * Self-contained, so the resize suite's timeout dump runs this same function in the page.
 */
export function pinnedByBox(box: { top: number; bottom: number }, line: number, viewBottom: number): boolean {
  return box.bottom > line && box.top < viewBottom && box.top < line;
}
