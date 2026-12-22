/**
 * Going through the lines changed since the reader viewed a file (lib/since-viewed.ts): `y` goes to the next run of
 * them below the top of the code, Shift+Y to the one before, in whatever diffs of the active view are on screen,
 * Changes or an explanation's code. Each diff with such lines registers itself while it shows them.
 */

export const SINCE_VIEWED_KEYS = { next: 'y', previous: 'Y' } as const;
/** "Only what changed" (components/SinceReviewDiff.tsx): presses the switch of the hunk being read (lib/use-diff-layout-shortcuts.ts). */
export const ONLY_CHANGED_KEY = 'o';

export interface SinceViewedTarget {
  /** The diff's element: diffs go in document order. */
  root: HTMLElement;
  /** The first new line of each run, and each place lines were removed at, in order. */
  stops: () => readonly number[];
  /**
   * Where a stop's row is now, in client pixels: its row, or where the gap bar or unmounted slice that holds it is;
   * undefined when the diff cannot place it.
   */
  top: (line: number) => number | undefined;
  /** Where a row a jump took the reader to sits: right under the pinned headers. */
  landing: () => number;
  /** The highest line of the file, to place a stop whose row is not rendered. */
  lineCount: number;
  go: (line: number) => void;
}

const targets = new Set<SinceViewedTarget>();
export function registerSinceTarget(target: SinceViewedTarget): () => void {
  targets.add(target);
  return () => targets.delete(target);
}

/** A stop, with where it is now. */
interface Stop {
  target: SinceViewedTarget;
  line: number;
  y: number;
}

/** Every stop of the diffs under `scope` that show, in reading order. */
export function sinceStops(scope: ParentNode): Stop[] {
  const shown = [...targets]
    .filter((target) => target.root.isConnected && scope.contains(target.root) && target.root.checkVisibility())
    .sort((a, b) => (a.root.compareDocumentPosition(b.root) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  return shown.flatMap((target) => {
    const box = target.root.getBoundingClientRect();
    let previous = -Infinity;
    return target.stops().map((line) => {
      // A stop the diff cannot place is placed by its line's share of the diff's height. Stops keep their line order:
      // an estimate never puts one above a stop before it.
      const y = Math.max(
        previous,
        target.top(line) ?? box.top + (box.height * (line - 1)) / Math.max(1, target.lineCount)
      );
      previous = y;
      return { target, line, y };
    });
  });
}

/** The stop the last press went to, while it is still on screen: the next press goes on from it, by order. */
export interface LastStop<T> {
  target: T;
  line: number;
}
/**
 * The stop to go to from the view as it is. After a press whose stop is still on screen, the one after it (before it,
 * for `-1`) in order: a stop near the end of a diff that the view cannot scroll up to the top never holds the next press
 * back. Otherwise the first below the row at the top of the code, or the last above it.
 */
export function nextStop<T extends { landing: () => number }, S extends { y: number; line: number; target: T }>(
  stops: readonly S[],
  direction: 1 | -1,
  last?: LastStop<T>
): S | undefined {
  const index = last ? stops.findIndex((stop) => stop.target === last.target && stop.line === last.line) : -1;
  if (index >= 0) {
    const next = index + direction;
    return next >= 0 && next < stops.length ? stops[next] : undefined;
  }
  const SLACK = 4;
  if (direction === 1) return stops.find((stop) => stop.y > stop.target.landing() + SLACK);
  for (let i = stops.length - 1; i >= 0; i--) if (stops[i].y < stops[i].target.landing() - SLACK) return stops[i];
  return undefined;
}

/** Goes to the next or previous stop under `scope`; false when there is none, so the key does nothing. */
let last: LastStop<SinceViewedTarget> | undefined;
export function stepSinceViewed(scope: ParentNode, direction: 1 | -1): boolean {
  const stops = sinceStops(scope);
  // The last stop counts while the reader can still see it; scrolled away, the view decides again.
  const previous = last && stops.find((stop) => stop.target === last?.target && stop.line === last.line);
  const shown = previous && previous.y >= 0 && previous.y <= innerHeight ? last : undefined;
  const stop = nextStop(stops, direction, shown);
  if (!stop) return false;
  last = { target: stop.target, line: stop.line };
  stop.target.go(stop.line);
  return true;
}
