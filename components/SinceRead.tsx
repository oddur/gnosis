import { Button } from './ui/button';
import { sinceReadStrip, type SinceRead } from '../lib/since-read';

/**
 * "Since you read" in the Explanation tab (lib/since-read.ts): what changed since the version the reader last opened.
 * Computed per reader, so exports leave it out.
 */
export interface SinceReadView {
  result: SinceRead;
  /** Commits between the version the reader read and this one, when the PR's commit list says. */
  commits?: number;
  /**
   * Each section's Viewed state, in order; undefined for one without files. The strip clears once the reader has read
   * every new and rewritten section in this version (lib/since-read.ts `sectionsNowSeen`).
   */
  viewed: readonly (boolean | undefined)[];
  /** Viewed marks carried from an earlier head have arrived (lib/use-viewed-files.ts): `viewed` reads as it will. */
  viewedSettled: boolean;
  /** What the reader had already read of this version when it opened. */
  seenAtOpen: ReadonlySet<string>;
  /** Saves the sections the reader reads now. */
  markSeen: (ids: readonly string[]) => void;
}

/** A section's change, in words: New or Rewritten. Unchanged sections have no badge. */
export function SinceReadBadge({ change }: { change: 'new' | 'rewritten' }) {
  return (
    <span className="since-read-badge" data-since-read-badge={change}>
      {change === 'new' ? 'New' : 'Rewritten'}
    </span>
  );
}

/**
 * The strip at the top of section 0: "Since you read (2 commits ago): 1 new · 2 rewritten · 5 unchanged", Show only
 * changes, and the sections removed since, by title.
 */
export function SinceReadStrip({
  view,
  onlyChanges,
  onOnlyChanges,
  canCollapse,
}: {
  view: SinceReadView;
  onlyChanges: boolean;
  onOnlyChanges: (next: boolean) => void;
  /** Show only changes: not for an explanation of one section, or one rewritten whole. */
  canCollapse: boolean;
}) {
  const strip = sinceReadStrip(view.result, view.commits);
  const sections = canCollapse;
  return (
    // A labelled region; only the summary is a live region, so the toggle and the removed list are never announced.
    <section className="since-read-strip" data-since-read="" aria-label="Since you read">
      <div className="since-read-strip-line">
        <p className="since-read-summary" role="status">
          <strong>{strip.lead}</strong>
          {strip.counts.length > 0 && `: ${strip.counts.join(' · ')}`}
        </p>
        {sections && (
          <Button
            variant="outline"
            size="sm"
            aria-pressed={onlyChanges}
            data-since-read-only=""
            onClick={() => onOnlyChanges(!onlyChanges)}
          >
            Show only changes
          </Button>
        )}
      </div>
      {strip.removed && (
        <p className="since-read-removed" data-since-read-removed="">
          {strip.removed.label}: {strip.removed.titles.join(', ')}
        </p>
      )}
    </section>
  );
}
