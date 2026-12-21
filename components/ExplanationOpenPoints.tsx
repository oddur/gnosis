import { Markdown } from './Markdown';
import { shownOpenPoints } from '../lib/open-points';

/**
 * "Open points a reviewer may want to raise" under the overview: research's open questions (lib/research-pipeline.ts
 * `openPoints`), shown as questions, never as facts. None when research left none.
 */
export function ExplanationOpenPoints({
  points,
  capped = false,
}: {
  points: readonly unknown[] | undefined;
  /** Already cut to the shared length (an export's, cut on the text before its links): shown as they are. */
  capped?: boolean;
}) {
  const shown = shownOpenPoints(points, capped);
  if (!shown.length) return null;
  return (
    <section className="explanation-open-points" aria-label="Open points a reviewer may want to raise">
      <h3 className="explanation-open-points-title">Open points a reviewer may want to raise</h3>
      <ul>
        {shown.map((point) => (
          <li key={point}>
            <Markdown className="reading-prose">{point}</Markdown>
          </li>
        ))}
      </ul>
    </section>
  );
}
