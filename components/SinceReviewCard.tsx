import { Check, ChevronRight, GitCompareArrows, RefreshCw } from 'lucide-react';
import { Button } from './ui/button';
import { factsLine } from '../lib/since-review';
import type { ChangedSection, ExplanationChanges } from '../lib/since-review-explanation';

/** A changed section's generated sentence (phase 3): on its way, written, or not to be had. */
export type SectionSummary = { state: 'loading' } | { state: 'ready'; text: string } | { state: 'unavailable' };

/**
 * "Changes since your review" in the Explanation (lib/since-review.ts): what the reader needs to come back to a PR
 * after a push. Computed per reader, so exports leave it out.
 */
export interface SinceReviewView extends ExplanationChanges {
  /** Files the PR's diff no longer has, taken back out since the review: "Reverted since your review". */
  reverted: { url: string; path: string }[];
  /** Each PR with changes and the baseline they count from ("Since your review on Dec 18 (abc1234)"). */
  groups: { url: string; label: string; number?: number; title?: string }[];
  stack: boolean;
  /** Changed sections open, unchanged ones and the Brief folded. */
  returnMode: boolean;
  /** Every change since the review is read at this head. */
  allRead: boolean;
  /** The explanation was updated since the reader last read it, Brief and all. */
  briefUpdated: boolean;
  summaries?: ReadonlyMap<string, SectionSummary>;
  onShowWhole: () => void;
  onMarkRead: () => void;
  /** The reader read these changed sections (by stable id). */
  onSeen: (ids: readonly string[]) => void;
  /** The explanation is behind the head: the existing update path. */
  onUpdate?: () => void;
}

const plural = (count: number, one: string) => `${count.toLocaleString()} ${count === 1 ? one : `${one}s`}`;

/** The card's one overall line: sections, files and lines, each comparison hunk counted once. */
export function overallLine(view: Pick<SinceReviewView, 'sections' | 'uncovered' | 'totals'> & { reverted?: readonly unknown[] }): string {
  const { files, added, removed } = view.totals;
  const parts = [plural(view.sections.length, 'section') + ' changed', plural(files, 'file'), `+${added.toLocaleString()} −${removed.toLocaleString()}`];
  if (view.uncovered.length) parts.splice(1, 0, `${view.uncovered.length.toLocaleString()} not covered yet`);
  if (view.reverted?.length) parts.splice(1, 0, `${plural(view.reverted.length, 'file')} reverted`);
  return parts.join(' · ');
}

function SectionRow({ section, summary, onNavigate }: { section: ChangedSection; summary?: SectionSummary; onNavigate: (index: number) => void }) {
  return (
    <li>
      <button type="button" className="since-review-section" data-since-review-section={section.index} onClick={() => onNavigate(section.index)}>
        <span className="since-review-section-title">
          <span className="since-review-section-index">{section.index}</span>
          {section.title}
          {section.notInExplanation && (
            <span className="since-read-badge" data-since-review-behind="">
              Not yet in the explanation
            </span>
          )}
          <ChevronRight size={14} aria-hidden="true" />
        </span>
        <span className="since-review-facts" data-since-review-facts="">
          {factsLine(section.changes)}
        </span>
        {summary?.state === 'ready' && (
          <span className="since-review-summary" data-since-review-summary="ready">
            {/* Names in backticks show as code. */}
            {summary.text.split(/(`[^`]+`)/).map((part, i) => (part.length > 2 && part.startsWith('`') && part.endsWith('`') ? <code key={i}>{part.slice(1, -1)}</code> : part))}
          </span>
        )}
        {summary?.state === 'loading' && (
          <span className="since-review-summary" data-since-review-summary="loading" aria-hidden="true">
            Summarizing…
          </span>
        )}
      </button>
    </li>
  );
}

/** The card at the top of the explanation. */
export function SinceReviewCard({ view, onNavigate }: { view: SinceReviewView; onNavigate: (index: number) => void }) {
  const grouped = view.stack
    ? view.groups.map((group) => ({
        group,
        sections: view.sections.filter((section) => section.changes.url === group.url),
        uncovered: view.uncovered.filter((file) => file.url === group.url),
        reverted: view.reverted.filter((file) => file.url === group.url),
      }))
    : [{ group: view.groups[0], sections: view.sections, uncovered: view.uncovered, reverted: view.reverted }];
  return (
    <div role="region" className="since-review-card" data-since-review-card="" data-return-mode={view.returnMode || undefined} aria-labelledby="since-review-heading">
      <div className="since-review-card-heading">
        <GitCompareArrows size={16} aria-hidden="true" />
        <h2 id="since-review-heading">Changes since your review</h2>
      </div>
      {view.allRead ? (
        <p className="since-review-overall" data-since-review-read="">
          <Check size={14} aria-hidden="true" /> You’ve read all changes since your review
        </p>
      ) : (
        <>
          <p className="since-review-overall" data-since-review-overall="">
            {overallLine(view)}
          </p>
          {grouped.map(({ group, sections, uncovered, reverted }) => (
            <div key={group.url} className="since-review-group" data-since-review-group={group.url}>
              <p className="since-review-baseline">
                {view.stack && group.number !== undefined ? <strong>#{group.number} {group.title} · </strong> : null}
                {group.label}
              </p>
              {sections.length > 0 && (
                <ol className="since-review-sections">
                  {sections.map((section) => (
                    <SectionRow key={section.id} section={section} summary={view.summaries?.get(section.id)} onNavigate={onNavigate} />
                  ))}
                </ol>
              )}
              {reverted.length > 0 && (
                <p className="since-review-reverted" data-since-review-reverted="">
                  <strong>Reverted since your review:</strong> {reverted.map((file) => file.path).join(', ')}
                </p>
              )}
              {uncovered.length > 0 && (
                <div className="since-review-uncovered" data-since-review-uncovered="">
                  <strong>Not covered yet</strong>
                  <ul>
                    {uncovered.map((file) => (
                      <li key={file.path}>
                        <span>{file.path}</span>
                        <span className="since-review-facts">{file.hunks.some((hunk) => hunk.rows.length) ? `+${file.added.toLocaleString()} −${file.removed.toLocaleString()}` : 'changed'}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ))}
        </>
      )}
      <div className="since-review-actions">
        {view.behind && view.onUpdate && (
          <Button size="sm" data-since-review-update="" onClick={view.onUpdate}>
            <RefreshCw aria-hidden="true" /> Update explanation
          </Button>
        )}
        {view.returnMode && (
          <Button size="sm" variant="outline" data-since-review-whole="" onClick={view.onShowWhole}>
            Show the whole explanation
          </Button>
        )}
        {!view.allRead && (
          <Button size="sm" variant="ghost" data-since-review-mark-read="" onClick={view.onMarkRead}>
            <Check aria-hidden="true" /> Mark changes as read
          </Button>
        )}
      </div>
    </div>
  );
}
