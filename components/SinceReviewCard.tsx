import { useId } from 'react';
import { Check, ChevronRight, GitCompareArrows, RefreshCw } from 'lucide-react';
import { Button } from './ui/button';
import { NO_LINE_DETAILS, factsLine, sinceHeading, type InterdiffRebase, type SinceReviewBaseline } from '../lib/since-review';
import type { ChangedSection, ExplanationChanges } from '../lib/since-review-explanation';

/** A changed section's generated sentence (phase 3): on its way, written, or failed (the facts stay). */
export type SectionSummary = { state: 'loading' } | { state: 'ready'; text: string } | { state: 'failed' };

/** One PR the changes count in, and its baseline. A stack has one per member with changes. */
export interface SinceReviewGroup {
  url: string;
  kind: SinceReviewBaseline['kind'];
  /** "Dec 18 · abc1234", beside the heading or the PR's name (lib/since-review.ts `baselineDetail`). */
  detail: string;
  /** The same in words, for its tooltip: "Since your review on Dec 18 (abc1234)". */
  label: string;
  number?: number;
  title?: string;
  /** The PR's fork point moved since the review (lib/since-review-rebase.ts): the base's changes are left out. */
  rebased?: InterdiffRebase;
}

/**
 * "Changes since your review" in the Explanation (lib/since-review.ts): what the reader needs to come back to a PR
 * after a push. Computed per reader, so exports leave it out.
 */
export interface SinceReviewView extends ExplanationChanges {
  /** Files the PR's diff no longer has, taken back out since the review: "Reverted since your review". */
  reverted: { url: string; path: string }[];
  /** Each PR with changes and the baseline they count from. */
  groups: SinceReviewGroup[];
  stack: boolean;
  /** Changed sections open, unchanged ones and the Brief folded. */
  returnMode: boolean;
  /** Every change since the review is read at this head. */
  allRead: boolean;
  /** The explanation was updated since the reader last read it, Brief and all. */
  briefUpdated: boolean;
  summaries?: ReadonlyMap<string, SectionSummary>;
  /** Asks for the summaries again after they failed. */
  onRetrySummary?: () => void;
  onShowWhole: () => void;
  onMarkRead: () => void;
  /** The reader read these changed sections (by stable id). */
  onSeen: (ids: readonly string[]) => void;
  /** The explanation is behind the head: the existing update path. */
  onUpdate?: () => void;
}

const plural = (count: number, one: string) => `${count.toLocaleString()} ${count === 1 ? one : `${one}s`}`;

/**
 * The card's overall line: sections, files and lines, each comparison hunk counted once. Reverted files and the
 * changes in no section have lists of their own. Undefined with one section: its own facts say the same.
 */
export function overallLine(view: Pick<SinceReviewView, 'sections' | 'totals'>): string | undefined {
  if (view.sections.length < 2) return undefined;
  const { files, added, removed } = view.totals;
  return [plural(view.sections.length, 'section'), plural(files, 'file'), `+${added.toLocaleString()} −${removed.toLocaleString()}`].join(' · ');
}

/** "since your review" or "since you last read": what the card's words count from. */
const sincePhrase = (groups: readonly SinceReviewGroup[]) => (sinceHeading(groups) === 'Changes since you last read' ? 'since you last read' : 'since your review');

/** What moved under the PR since the review, and that its changes are left out: "Rebased since your review. …". */
export const rebasedText = (rebased: InterdiffRebase, since: string) =>
  rebased === 'rebase'
    ? `Rebased ${since}. Changes that came from the base are left out.`
    : `The base was merged in ${since}. Changes that came with it are left out.`;

/** Names in backticks show as code. */
const withCode = (text: string) =>
  text.split(/(`[^`]+`)/).map((part, i) => (part.length > 2 && part.startsWith('`') && part.endsWith('`') ? <code key={i}>{part.slice(1, -1)}</code> : part));

/**
 * One changed section: its title is the jump (the whole row is its target), then the sentence, then the facts. The
 * sentence's slot is a live region from the start, so the sentence is read out when it arrives; a failed one offers
 * Retry, outside the jump.
 */
function SectionRow({ section, summary, onNavigate, onRetry }: { section: ChangedSection; summary?: SectionSummary; onNavigate: (index: number) => void; onRetry?: () => void }) {
  const id = useId();
  return (
    <li className="since-review-section" data-since-review-row={section.index}>
      <button
        type="button"
        className="since-review-section-jump"
        data-since-review-section={section.index}
        aria-describedby={`${id}-summary ${id}-facts`}
        onClick={() => onNavigate(section.index)}
      >
        <span className="since-review-section-index">{section.index}</span>
        <span className="since-review-section-title">{section.title}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>
      <p id={`${id}-summary`} className="since-review-summary" data-since-review-summary={summary?.state} aria-live="polite">
        {summary?.state === 'ready' && withCode(summary.text)}
        {summary?.state === 'loading' && 'Summarizing…'}
        {summary?.state === 'failed' && (
          <>
            No summary
            {onRetry && (
              <>
                <span aria-hidden="true"> · </span>
                <button type="button" className="since-review-retry" data-since-review-retry="" onClick={onRetry}>
                  Retry
                </button>
              </>
            )}
          </>
        )}
      </p>
      <p id={`${id}-facts`} className="since-review-facts" data-since-review-facts="">
        {factsLine(section.changes)}
      </p>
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
      })).filter((one) => one.sections.length + one.uncovered.length + one.reverted.length > 0)
    : [{ group: view.groups[0], sections: view.sections, uncovered: view.uncovered, reverted: view.reverted }];
  const heading = sinceHeading(view.groups);
  const since = sincePhrase(view.groups);
  const single = !view.stack ? view.groups[0] : undefined;
  const overall = overallLine(view);
  // The explanation is older than the changes: one note for all of them, not one per section.
  const behind = view.sections.some((section) => section.notInExplanation);
  return (
    <section
      className="since-review-card"
      data-since-review-card=""
      data-return-mode={view.returnMode || undefined}
      data-stack={view.stack || undefined}
      aria-labelledby="since-review-heading"
    >
      <div className="since-review-card-heading">
        <GitCompareArrows size={16} aria-hidden="true" />
        <h2 id="since-review-heading">
          {heading}
          {single && (
            <span className="since-review-baseline" data-since-review-baseline={single.kind} title={single.label}>
              <span aria-hidden="true"> · </span>
              <span className="sr-only">, </span>
              {single.detail}
            </span>
          )}
        </h2>
      </div>
      {view.allRead ? (
        <p className="since-review-overall" data-since-review-read="">
          <Check size={14} aria-hidden="true" /> You’ve read all changes {since}
        </p>
      ) : (
        <>
          {overall && (
            <p className="since-review-overall" data-since-review-overall="">
              {overall}
            </p>
          )}
          {behind && (
            <p className="since-review-behind" data-since-review-behind="">
              The explanation is older than these changes.
            </p>
          )}
          {!view.stack && single?.rebased && (
            <p className="since-review-behind" data-since-review-rebased={single.rebased}>
              {rebasedText(single.rebased, since)}
            </p>
          )}
          {grouped.map(({ group, sections, uncovered, reverted }) => (
            <div key={group.url} className="since-review-group" data-since-review-group={group.url}>
              {view.stack && (
                <h3 className="since-review-group-heading" title={group.label}>
                  {group.number !== undefined && <span className="since-review-group-number">#{group.number}</span>}
                  <span className="since-review-group-title">{group.title}</span>
                  <span className="since-review-baseline">
                    <span aria-hidden="true"> · </span>
                    <span className="sr-only">, </span>
                    {group.detail}
                  </span>
                </h3>
              )}
              {view.stack && group.rebased && (
                <p className="since-review-behind" data-since-review-rebased={group.rebased}>
                  {rebasedText(group.rebased, since)}
                </p>
              )}
              {sections.length > 0 && (
                <ol className="since-review-sections">
                  {sections.map((section) => (
                    <SectionRow key={section.id} section={section} summary={view.summaries?.get(section.id)} onNavigate={onNavigate} onRetry={view.onRetrySummary} />
                  ))}
                </ol>
              )}
              {reverted.length > 0 && (
                <p className="since-review-list" data-since-review-reverted="">
                  <strong>Reverted {since}:</strong> {reverted.map((file) => file.path).join(', ')}
                </p>
              )}
              {uncovered.length > 0 && (
                <p className="since-review-list" data-since-review-uncovered="">
                  <strong>Not in any section:</strong>{' '}
                  {uncovered.map((file, i) => (
                    <span key={file.path} data-since-review-uncovered-file={file.path}>
                      {i > 0 && ', '}
                      {file.path}{' '}
                      <span className="since-review-list-facts">
                        ({file.hunks.some((hunk) => hunk.rows.length) ? `+${file.added.toLocaleString()} −${file.removed.toLocaleString()}` : NO_LINE_DETAILS})
                      </span>
                    </span>
                  ))}
                </p>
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
    </section>
  );
}
