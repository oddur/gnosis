/**
 * Going through the lines changed since the reader viewed a file (lib/since-viewed.ts): `y` goes to the next run of
 * them below the top of the code, Shift+Y to the one before, in whatever diffs of the active view are on screen,
 * Changes or an explanation's code. Each diff with such lines registers itself while it shows them.
 */

export const SINCE_VIEWED_KEYS = { next: 'y', previous: 'Y' } as const;

export interface SinceViewedTarget {
  /** The diff's element: diffs go in document order. */
  root: HTMLElement;
  /** The first new line of each run, and each place lines were removed at, in order. */
  stops: () => readonly number[];
  /** Where a stop's row is now, in client pixels; undefined when its row is not rendered (a slice not mounted yet). */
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
    return target.stops().map((line) => ({
      target,
      line,
      // A row not rendered yet is placed by its line's share of the diff's height.
      y: target.top(line) ?? box.top + (box.height * (line - 1)) / Math.max(1, target.lineCount),
    }));
  });
}

/**
 * The stop to go to from the view as it is: the first below the row at the top of the code, or for `-1` the last
 * above it. A stop a jump landed on sits at the top, so the next press goes on from it.
 */
export function nextStop<S extends { y: number; target: { landing: () => number } }>(
  stops: readonly S[],
  direction: 1 | -1
): S | undefined {
  const SLACK = 4;
  if (direction === 1) return stops.find((stop) => stop.y > stop.target.landing() + SLACK);
  for (let i = stops.length - 1; i >= 0; i--) if (stops[i].y < stops[i].target.landing() - SLACK) return stops[i];
  return undefined;
}

/** Goes to the next or previous stop under `scope`; false when there is none, so the key does nothing. */
export function stepSinceViewed(scope: ParentNode, direction: 1 | -1): boolean {
  const stop = nextStop(sinceStops(scope), direction);
  if (!stop) return false;
  stop.target.go(stop.line);
  return true;
}
