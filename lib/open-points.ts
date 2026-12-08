/** The longest open point shown (lib/research-pipeline.ts `openPoints`), in the tab and in an export. */
export const MAX_OPEN_POINT_LENGTH = 600;

/** The open points a list shows: at most six, cut to the shared length unless they come cut (an export's are). */
export const shownOpenPoints = (points: readonly unknown[] | undefined, capped = false): string[] =>
  (points ?? [])
    .filter((point): point is string => typeof point === 'string' && !!point.trim())
    .slice(0, 6)
    .map((point) => (capped ? point : capOpenPoint(point)));

/** An open point cut to the shared length with an ellipsis, so the tab and an export show the same text. */
export const capOpenPoint = (text: string): string =>
  text.length > MAX_OPEN_POINT_LENGTH ? `${text.slice(0, MAX_OPEN_POINT_LENGTH - 1).trimEnd()}…` : text;
